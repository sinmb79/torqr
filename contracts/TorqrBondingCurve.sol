// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";
import "@openzeppelin/contracts/access/Ownable.sol";

/**
 * @title TorqrBondingCurve
 * @notice Manages token trading along a quadratic bonding curve.
 *         Price = a * supply^2 + b
 *         When market cap hits graduation threshold, triggers graduation.
 *
 * @dev Each token has its own curve state tracked in this single contract.
 *      All trades are in WLC (native token).
 */
contract TorqrBondingCurve is ReentrancyGuard, Pausable, Ownable {
    // ======================== Structs ========================

    struct CurveState {
        address token;
        address creator;
        uint256 totalSupply;      // Total token supply allocated to curve
        uint256 soldSupply;       // Tokens sold so far
        uint256 reserveWLC;       // WLC collected in curve
        bool graduated;
        bool exists;
    }

    // ======================== Constants ========================

    // Curve: Price = A * supply^2 / PRECISION + B
    // A and B are set per token at initialization (allows customization later)
    uint256 public constant DEFAULT_A = 1;               // coefficient a
    uint256 public constant DEFAULT_B = 100;              // base price in wei (0.0000000000000001 WLC)
    uint256 public constant PRECISION = 1e18;
    uint256 public constant CURVE_SUPPLY = 800_000_000 * 1e18;  // 80% of 1B tokens on curve
    uint256 public constant TOTAL_SUPPLY = 1_000_000_000 * 1e18; // 1B total

    uint256 public graduationThreshold = 10 ether; // 10 WLC market cap to graduate
    uint256 public tradingFee = 100; // 1% (basis points, 10000 = 100%)
    uint256 public constant FEE_DENOMINATOR = 10000;
    uint256 public constant MAX_BUY_PER_BLOCK = 50_000_000 * 1e18; // Anti-MEV: max 5% per block

    address public factory;
    address public feeVault;
    address public poolFactory; // address that can create AMM pools on graduation

    // ======================== State ========================

    mapping(address => CurveState) public curves;
    mapping(address => mapping(uint256 => uint256)) public blockBuyAmount; // token => block => amount

    // ======================== Events ========================

    event TokenListed(address indexed token, address indexed creator, uint256 curveSupply);
    event Buy(address indexed token, address indexed buyer, uint256 wlcIn, uint256 tokensOut, uint256 fee);
    event Sell(address indexed token, address indexed seller, uint256 tokensIn, uint256 wlcOut, uint256 fee);
    event GraduationTriggered(address indexed token, uint256 reserveWLC, uint256 remainingTokens);

    // ======================== Modifiers ========================

    modifier onlyFactory() {
        require(msg.sender == factory, "Only factory");
        _;
    }

    modifier curveExists(address token) {
        require(curves[token].exists, "Curve not found");
        _;
    }

    modifier notGraduated(address token) {
        require(!curves[token].graduated, "Already graduated");
        _;
    }

    // ======================== Constructor ========================

    constructor(address _feeVault) Ownable(msg.sender) {
        require(_feeVault != address(0), "Invalid feeVault");
        feeVault = _feeVault;
    }

    // ======================== Admin ========================

    function setFactory(address _factory) external onlyOwner {
        require(_factory != address(0), "Invalid factory");
        factory = _factory;
    }

    function setPoolFactory(address _poolFactory) external onlyOwner {
        poolFactory = _poolFactory;
    }

    function setGraduationThreshold(uint256 _threshold) external onlyOwner {
        graduationThreshold = _threshold;
    }

    function setTradingFee(uint256 _fee) external onlyOwner {
        require(_fee <= 500, "Fee too high"); // max 5%
        tradingFee = _fee;
    }

    function pause() external onlyOwner { _pause(); }
    function unpause() external onlyOwner { _unpause(); }

    // ======================== Curve Initialization ========================

    /**
     * @notice Called by Factory when a new token is created.
     *         Token's curve supply is transferred to this contract.
     */
    function initializeCurve(
        address token,
        address creator,
        uint256 curveSupply
    ) external onlyFactory {
        require(!curves[token].exists, "Already initialized");

        curves[token] = CurveState({
            token: token,
            creator: creator,
            totalSupply: curveSupply,
            soldSupply: 0,
            reserveWLC: 0,
            graduated: false,
            exists: true
        });

        emit TokenListed(token, creator, curveSupply);
    }

    // ======================== Price Calculation ========================

    /**
     * @notice Calculate the cost to buy `amount` tokens starting from current sold supply.
     *         Integral of Price curve: ∫(a*x^2 + b)dx from s to s+amount
     *         = a/3 * ((s+amount)^3 - s^3) / PRECISION^2 + b * amount / PRECISION
     */
    function getBuyPrice(address token, uint256 amount) public view curveExists(token) returns (uint256) {
        CurveState storage curve = curves[token];
        require(curve.soldSupply + amount <= curve.totalSupply, "Exceeds supply");

        return _integralCost(curve.soldSupply, amount);
    }

    /**
     * @notice Calculate the WLC received for selling `amount` tokens.
     */
    function getSellPrice(address token, uint256 amount) public view curveExists(token) returns (uint256) {
        CurveState storage curve = curves[token];
        require(amount <= curve.soldSupply, "Exceeds sold");

        return _integralCost(curve.soldSupply - amount, amount);
    }

    /**
     * @notice Get current spot price for the next token.
     */
    function getCurrentPrice(address token) external view curveExists(token) returns (uint256) {
        CurveState storage curve = curves[token];
        uint256 s = curve.soldSupply;
        // Price = A * s^2 / PRECISION^2 + B
        return (DEFAULT_A * s * s) / (PRECISION * PRECISION) + DEFAULT_B;
    }

    // ======================== Trading ========================

    /**
     * @notice Buy tokens with WLC.
     */
    function buy(address token, uint256 minTokensOut)
        external
        payable
        nonReentrant
        whenNotPaused
        curveExists(token)
        notGraduated(token)
        returns (uint256 tokensOut)
    {
        require(msg.value > 0, "Send WLC");

        // Calculate fee
        uint256 fee = (msg.value * tradingFee) / FEE_DENOMINATOR;
        uint256 wlcAfterFee = msg.value - fee;

        // Calculate tokens purchasable with wlcAfterFee
        tokensOut = _getTokensForWLC(token, wlcAfterFee);
        require(tokensOut >= minTokensOut, "Slippage exceeded");
        require(tokensOut > 0, "Zero tokens");

        // Anti-MEV check
        blockBuyAmount[token][block.number] += tokensOut;
        require(blockBuyAmount[token][block.number] <= MAX_BUY_PER_BLOCK, "Max buy per block");

        // Update state
        CurveState storage curve = curves[token];
        curve.soldSupply += tokensOut;
        curve.reserveWLC += wlcAfterFee;

        // Transfer tokens to buyer
        IERC20(token).transfer(msg.sender, tokensOut);

        // Send fee to vault
        if (fee > 0) {
            (bool sent, ) = feeVault.call{value: fee}(
                abi.encodeWithSignature("receiveFee(address)", curve.creator)
            );
            require(sent, "Fee transfer failed");
        }

        emit Buy(token, msg.sender, msg.value, tokensOut, fee);

        // Check graduation
        if (curve.reserveWLC >= graduationThreshold) {
            _triggerGraduation(token);
        }
    }

    /**
     * @notice Sell tokens for WLC.
     */
    function sell(address token, uint256 amount, uint256 minWLCOut)
        external
        nonReentrant
        whenNotPaused
        curveExists(token)
        notGraduated(token)
        returns (uint256 wlcOut)
    {
        require(amount > 0, "Zero amount");

        CurveState storage curve = curves[token];

        // Calculate WLC to return
        uint256 grossWLC = getSellPrice(token, amount);
        uint256 fee = (grossWLC * tradingFee) / FEE_DENOMINATOR;
        wlcOut = grossWLC - fee;
        require(wlcOut >= minWLCOut, "Slippage exceeded");

        // Transfer tokens from seller to this contract
        IERC20(token).transferFrom(msg.sender, address(this), amount);

        // Update state
        curve.soldSupply -= amount;
        curve.reserveWLC -= grossWLC;

        // Send WLC to seller
        (bool sent, ) = msg.sender.call{value: wlcOut}("");
        require(sent, "WLC transfer failed");

        // Send fee to vault
        if (fee > 0) {
            (bool feeSent, ) = feeVault.call{value: fee}(
                abi.encodeWithSignature("receiveFee(address)", curve.creator)
            );
            require(feeSent, "Fee transfer failed");
        }

        emit Sell(token, msg.sender, amount, wlcOut, fee);
    }

    // ======================== Graduation ========================

    function _triggerGraduation(address token) internal {
        CurveState storage curve = curves[token];

        // CRITICAL: poolFactory must be set before graduation can proceed
        require(poolFactory != address(0), "Pool factory not configured");

        curve.graduated = true;

        uint256 remainingTokens = curve.totalSupply - curve.soldSupply;
        uint256 reserveWLC = curve.reserveWLC;

        // Reset reserve (will be sent to pool)
        curve.reserveWLC = 0;

        emit GraduationTriggered(token, reserveWLC, remainingTokens);

        // Approve tokens to pool factory
        IERC20(token).approve(poolFactory, remainingTokens);

        // Send WLC and token info to pool factory for AMM creation
        (bool success, ) = poolFactory.call{value: reserveWLC}(
            abi.encodeWithSignature(
                "createPool(address,uint256,address)",
                token,
                remainingTokens,
                curve.creator
            )
        );
        require(success, "Pool creation failed");
    }

    // ======================== Internal Math ========================

    /**
     * @dev Calculate integral cost from soldSupply=start for `amount` tokens.
     *      Cost = A/3 * ((start+amount)^3 - start^3) / PRECISION^2 + B * amount / PRECISION
     *
     *      Using scaled arithmetic to avoid overflow:
     *      We work in units of 1e18 (PRECISION) for token amounts.
     */
    function _integralCost(uint256 start, uint256 amount) internal pure returns (uint256) {
        // Normalize to avoid overflow: work in "token units" (divide by 1e18)
        // s = start / 1e18, a = amount / 1e18
        // Cost = A/3 * ((s+a)^3 - s^3) * 1e18 + B * a

        uint256 s = start / PRECISION;
        uint256 a = amount / PRECISION;
        uint256 sa = s + a;

        // (s+a)^3 - s^3 = 3*s^2*a + 3*s*a^2 + a^3
        uint256 cubeDiff = 3 * s * s * a + 3 * s * a * a + a * a * a;

        // Cost in wei
        uint256 quadraticPart = (DEFAULT_A * cubeDiff * PRECISION) / 3;
        uint256 linearPart = DEFAULT_B * amount / PRECISION;

        return quadraticPart + linearPart;
    }

    /**
     * @dev Given wlcAmount, calculate how many tokens can be purchased.
     *      Binary search approach for accuracy.
     */
    function _getTokensForWLC(address token, uint256 wlcAmount) internal view returns (uint256) {
        CurveState storage curve = curves[token];
        uint256 remaining = curve.totalSupply - curve.soldSupply;

        if (remaining == 0) return 0;

        // Binary search for the amount of tokens
        uint256 low = 0;
        uint256 high = remaining;
        uint256 step = 1e18; // 1 token minimum granularity

        while (high - low > step) {
            uint256 mid = (low + high) / 2;
            // Round mid to nearest token unit
            mid = (mid / step) * step;
            if (mid == low) mid = low + step;

            uint256 cost = _integralCost(curve.soldSupply, mid);
            if (cost <= wlcAmount) {
                low = mid;
            } else {
                high = mid;
            }
        }

        return low;
    }

    // ======================== View ========================

    function getCurveState(address token) external view returns (CurveState memory) {
        return curves[token];
    }

    function getProgress(address token) external view curveExists(token) returns (uint256) {
        CurveState storage curve = curves[token];
        if (graduationThreshold == 0) return 10000;
        return (curve.reserveWLC * 10000) / graduationThreshold; // basis points
    }

    receive() external payable {}
}
