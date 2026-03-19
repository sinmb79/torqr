// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface ITorqrPool {
    event Swap(
        address indexed sender,
        bool wlcIn,
        uint256 amountIn,
        uint256 amountOut
    );

    event LiquidityAdded(
        uint256 wlcAmount,
        uint256 tokenAmount,
        uint256 lpMinted
    );

    event LiquidityBurned(uint256 lpAmount);

    function swap(bool wlcIn, uint256 amountIn, uint256 minAmountOut) external payable returns (uint256);
    function getReserves() external view returns (uint256 reserveWLC, uint256 reserveToken);
    function getAmountOut(bool wlcIn, uint256 amountIn) external view returns (uint256);
    function token() external view returns (address);
}
