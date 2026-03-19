// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "./TorqrToken.sol";
import "./TorqrBondingCurve.sol";
import "./TorqrPool.sol";
import "./TorqrFeeVault.sol";
import "./TorqrLock.sol";
import "./interfaces/ITorqrFactory.sol";

/**
 * @title TorqrFactory
 * @notice Main entry point for Torqr platform.
 *         Creates new tokens, initializes bonding curves,
 *         and handles pool creation on graduation.
 */
contract TorqrFactory is ITorqrFactory, Ownable, ReentrancyGuard {
    // ======================== Constants ========================

    uint256 public constant TOTAL_SUPPLY = 1_000_000_000 * 1e18; // 1B tokens
    uint256 public constant CURVE_SUPPLY = 800_000_000 * 1e18;   // 80% to bonding curve
    uint256 public constant CREATOR_SUPPLY = 200_000_000 * 1e18;  // 20% to creator (locked)

    uint256 public creationFee = 1 ether; // 1 WLC

    // ======================== State ========================

    TorqrBondingCurve public bondingCurve;
    TorqrFeeVault public feeVault;
    address public lockContract;

    address[] public allTokens;
    mapping(address => TokenInfo) public tokenInfos;
    mapping(address => address) public tokenPools; // token => pool address

    // ======================== Events ========================
    // (inherited from ITorqrFactory)

    event PoolCreated(address indexed token, address indexed pool);

    // ======================== Constructor ========================

    constructor(
        address _bondingCurve,
        address _feeVault
    ) Ownable(msg.sender) {
        bondingCurve = TorqrBondingCurve(payable(_bondingCurve));
        feeVault = TorqrFeeVault(payable(_feeVault));
    }

    // ======================== Admin ========================

    function setCreationFee(uint256 _fee) external onlyOwner {
        creationFee = _fee;
    }

    function setLockContract(address _lock) external onlyOwner {
        lockContract = _lock;
    }

    // ======================== Token Creation ========================

    /**
     * @notice Create a new token with bonding curve.
     *         80% of supply goes to bonding curve for trading.
     *         20% goes to creator (can be locked via TorqrLock).
     */
    function createToken(
        string calldata name,
        string calldata symbol,
        string calldata description,
        string calldata imageURI
    ) external payable override nonReentrant returns (address) {
        require(msg.value >= creationFee, "Insufficient creation fee");

        // Deploy new ERC-20 token
        // Mint total supply to this factory first
        TorqrToken newToken = new TorqrToken(
            name,
            symbol,
            description,
            imageURI,
            TOTAL_SUPPLY,
            msg.sender,
            address(this)
        );

        address tokenAddress = address(newToken);

        // Store token info
        tokenInfos[tokenAddress] = TokenInfo({
            tokenAddress: tokenAddress,
            creator: msg.sender,
            name: name,
            symbol: symbol,
            createdAt: block.timestamp,
            graduated: false
        });
        allTokens.push(tokenAddress);

        // Transfer curve supply to bonding curve
        IERC20(tokenAddress).transfer(address(bondingCurve), CURVE_SUPPLY);
        bondingCurve.initializeCurve(tokenAddress, msg.sender, CURVE_SUPPLY);

        // Transfer creator supply: lock with vesting or send directly
        if (lockContract != address(0)) {
            // Approve lock contract to pull tokens, then call lockTokens
            IERC20(tokenAddress).approve(lockContract, CREATOR_SUPPLY);
            TorqrLock(lockContract).lockTokens(
                tokenAddress,
                msg.sender,
                CREATOR_SUPPLY,
                TorqrLock(lockContract).DEFAULT_LOCK_DURATION()
            );
        } else {
            IERC20(tokenAddress).transfer(msg.sender, CREATOR_SUPPLY);
        }

        // Send creation fee to vault
        if (creationFee > 0) {
            (bool sent, ) = address(feeVault).call{value: creationFee}(
                abi.encodeWithSignature("receiveCreationFee()")
            );
            require(sent, "Fee transfer failed");
        }

        // Refund excess WLC
        uint256 excess = msg.value - creationFee;
        if (excess > 0) {
            (bool refunded, ) = msg.sender.call{value: excess}("");
            require(refunded, "Refund failed");
        }

        emit TokenCreated(tokenAddress, msg.sender, name, symbol, block.timestamp);

        return tokenAddress;
    }

    // ======================== Pool Creation (Graduation) ========================

    /**
     * @notice Called by BondingCurve when graduation is triggered.
     *         Creates AMM pool with remaining tokens + accumulated WLC.
     */
    function createPool(
        address token,
        uint256 tokenAmount,
        address creator
    ) external payable {
        require(msg.sender == address(bondingCurve), "Only bonding curve");
        require(tokenPools[token] == address(0), "Pool exists");

        // Get token metadata for LP token naming
        string memory tokenSymbol = TorqrToken(token).symbol();
        string memory lpName = string(abi.encodePacked("Torqr LP: ", tokenSymbol, "/WLC"));
        string memory lpSymbol = string(abi.encodePacked("tLP-", tokenSymbol));

        // Deploy new pool
        TorqrPool pool = new TorqrPool(token, lpName, lpSymbol);
        address poolAddress = address(pool);
        tokenPools[token] = poolAddress;

        // Transfer tokens from bonding curve (already approved)
        IERC20(token).transferFrom(address(bondingCurve), address(this), tokenAmount);

        // Approve pool to take tokens
        IERC20(token).approve(poolAddress, tokenAmount);

        // Initialize pool with WLC + tokens
        pool.initialize{value: msg.value}(tokenAmount);

        // Mark as graduated
        tokenInfos[token].graduated = true;

        emit TokenGraduated(token, poolAddress, block.timestamp);
        emit PoolCreated(token, poolAddress);
    }

    // ======================== Views ========================

    function getTokenInfo(address token) external view override returns (TokenInfo memory) {
        return tokenInfos[token];
    }

    function getAllTokens() external view override returns (address[] memory) {
        return allTokens;
    }

    function getTokenCount() external view override returns (uint256) {
        return allTokens.length;
    }

    function isTokenGraduated(address token) external view override returns (bool) {
        return tokenInfos[token].graduated;
    }

    function getPool(address token) external view returns (address) {
        return tokenPools[token];
    }

    receive() external payable {}
}
