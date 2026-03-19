// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/**
 * @title TorqrToken
 * @notice ERC-20 token created by TorqrFactory. Fixed supply minted at creation.
 */
contract TorqrToken is ERC20 {
    string public description;
    string public imageURI;
    address public creator;
    uint256 public createdAt;

    constructor(
        string memory _name,
        string memory _symbol,
        string memory _description,
        string memory _imageURI,
        uint256 _totalSupply,
        address _creator,
        address _mintTo
    ) ERC20(_name, _symbol) {
        description = _description;
        imageURI = _imageURI;
        creator = _creator;
        createdAt = block.timestamp;
        _mint(_mintTo, _totalSupply);
    }
}
