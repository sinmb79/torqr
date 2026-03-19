// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "./interfaces/ITorqrPool.sol";

/**
 * @title TorqrPool
 * @notice AMM pool (x*y=k) for graduated tokens. WLC <-> Token pair.
 *         LP tokens are minted to track liquidity shares, then burned
 *         to permanently lock initial liquidity (Pump.fun style).
 */
contract TorqrPool is ERC20, ReentrancyGuard, ITorqrPool {
    address public override token;
    address public factory;

    uint256 public reserveWLC;
    uint256 public reserveToken;

    uint256 public constant SWAP_FEE = 30; // 0.3%
    uint256 public constant FEE_DENOMINATOR = 10000;
    uint256 public constant MINIMUM_LIQUIDITY = 1000;

    address public constant BURN_ADDRESS = 0x000000000000000000000000000000000000dEaD;

    event Sync(uint256 reserveWLC, uint256 reserveToken);

    modifier onlyFactory() {
        require(msg.sender == factory, "Only factory");
        _;
    }

    constructor(
        address _token,
        string memory _name,
        string memory _symbol
    ) ERC20(_name, _symbol) {
        token = _token;
        factory = msg.sender;
    }

    /**
     * @notice Initialize pool with WLC + token liquidity from graduation.
     *         LP tokens minted and burned to permanently lock liquidity.
     */
    function initialize(uint256 tokenAmount) external payable onlyFactory {
        require(reserveWLC == 0 && reserveToken == 0, "Already initialized");
        require(msg.value > 0 && tokenAmount > 0, "Zero amounts");

        // Transfer tokens from factory
        IERC20(token).transferFrom(msg.sender, address(this), tokenAmount);

        reserveWLC = msg.value;
        reserveToken = tokenAmount;

        // Mint LP tokens and burn them (permanent liquidity lock)
        uint256 liquidity = _sqrt(msg.value * tokenAmount);
        require(liquidity > MINIMUM_LIQUIDITY, "Insufficient liquidity");

        // Mint minimum liquidity to burn address
        _mint(BURN_ADDRESS, MINIMUM_LIQUIDITY);
        // Mint rest to burn address too (permanently locked)
        _mint(BURN_ADDRESS, liquidity - MINIMUM_LIQUIDITY);

        emit LiquidityAdded(msg.value, tokenAmount, liquidity);
        emit LiquidityBurned(liquidity);
        emit Sync(reserveWLC, reserveToken);
    }

    /**
     * @notice Swap WLC for token or token for WLC.
     * @param wlcIn If true, user sends WLC and gets token. If false, sends token gets WLC.
     * @param amountIn Amount of input token (ignored for WLC in, uses msg.value).
     * @param minAmountOut Minimum output amount (slippage protection).
     */
    function swap(bool wlcIn, uint256 amountIn, uint256 minAmountOut)
        external
        payable
        override
        nonReentrant
        returns (uint256 amountOut)
    {
        if (wlcIn) {
            require(msg.value > 0, "Send WLC");
            amountIn = msg.value;
        } else {
            require(amountIn > 0, "Zero amount");
            require(msg.value == 0, "Don't send WLC");
        }

        amountOut = _getAmountOut(wlcIn, amountIn);
        require(amountOut >= minAmountOut, "Slippage exceeded");
        require(amountOut > 0, "Zero output");

        if (wlcIn) {
            // User sends WLC, gets token
            reserveWLC += amountIn;
            reserveToken -= amountOut;
            IERC20(token).transfer(msg.sender, amountOut);
        } else {
            // User sends token, gets WLC
            IERC20(token).transferFrom(msg.sender, address(this), amountIn);
            reserveToken += amountIn;
            reserveWLC -= amountOut;
            (bool sent, ) = msg.sender.call{value: amountOut}("");
            require(sent, "WLC transfer failed");
        }

        emit Swap(msg.sender, wlcIn, amountIn, amountOut);
        emit Sync(reserveWLC, reserveToken);
    }

    /**
     * @notice Get expected output amount for a swap.
     */
    function getAmountOut(bool wlcIn, uint256 amountIn)
        external
        view
        override
        returns (uint256)
    {
        return _getAmountOut(wlcIn, amountIn);
    }

    function getReserves()
        external
        view
        override
        returns (uint256, uint256)
    {
        return (reserveWLC, reserveToken);
    }

    // ======================== Internal ========================

    function _getAmountOut(bool wlcIn, uint256 amountIn) internal view returns (uint256) {
        require(reserveWLC > 0 && reserveToken > 0, "No liquidity");

        // Apply 0.3% fee
        uint256 amountInWithFee = amountIn * (FEE_DENOMINATOR - SWAP_FEE);

        uint256 reserveIn;
        uint256 reserveOut;

        if (wlcIn) {
            reserveIn = reserveWLC;
            reserveOut = reserveToken;
        } else {
            reserveIn = reserveToken;
            reserveOut = reserveWLC;
        }

        // x * y = k formula
        // amountOut = reserveOut * amountInWithFee / (reserveIn * FEE_DENOMINATOR + amountInWithFee)
        uint256 numerator = reserveOut * amountInWithFee;
        uint256 denominator = reserveIn * FEE_DENOMINATOR + amountInWithFee;

        return numerator / denominator;
    }

    function _sqrt(uint256 y) internal pure returns (uint256 z) {
        if (y > 3) {
            z = y;
            uint256 x = y / 2 + 1;
            while (x < z) {
                z = x;
                x = (y / x + x) / 2;
            }
        } else if (y != 0) {
            z = 1;
        }
    }

    receive() external payable {}
}
