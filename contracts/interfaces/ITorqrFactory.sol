// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface ITorqrFactory {
    struct TokenInfo {
        address tokenAddress;
        address creator;
        string name;
        string symbol;
        uint256 createdAt;
        bool graduated;
    }

    event TokenCreated(
        address indexed tokenAddress,
        address indexed creator,
        string name,
        string symbol,
        uint256 createdAt
    );

    event TokenGraduated(
        address indexed tokenAddress,
        address indexed poolAddress,
        uint256 graduatedAt
    );

    function createToken(
        string calldata name,
        string calldata symbol,
        string calldata description,
        string calldata imageURI
    ) external payable returns (address);

    function getTokenInfo(address token) external view returns (TokenInfo memory);
    function getAllTokens() external view returns (address[] memory);
    function getTokenCount() external view returns (uint256);
    function isTokenGraduated(address token) external view returns (bool);
}
