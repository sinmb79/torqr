// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title TorqrFeeVault
 * @notice Collects all platform fees (creation + trading + graduation).
 *         Distribution: 70% Treasury, 30% Creator (for trading fees).
 *         Creation fees: 100% Treasury.
 */
contract TorqrFeeVault is Ownable, ReentrancyGuard {
    uint256 public constant CREATOR_SHARE = 30;
    uint256 public constant TREASURY_SHARE = 70;
    uint256 public constant DENOMINATOR = 100;

    address public treasury;
    uint256 public treasuryBalance;

    mapping(address => uint256) public creatorEarnings;

    event FeeReceived(address indexed from, uint256 amount, address indexed creator);
    event CreatorClaimed(address indexed creator, uint256 amount);
    event TreasuryWithdrawn(address indexed treasury, uint256 amount);
    event TreasuryUpdated(address indexed newTreasury);

    constructor(address _treasury) Ownable(msg.sender) {
        require(_treasury != address(0), "Invalid treasury");
        treasury = _treasury;
    }

    /**
     * @notice Receive trading fee. Split between treasury and creator.
     */
    function receiveFee(address creator) external payable {
        require(msg.value > 0, "No fee sent");

        if (creator != address(0)) {
            uint256 creatorAmount = (msg.value * CREATOR_SHARE) / DENOMINATOR;
            uint256 treasuryAmount = msg.value - creatorAmount;
            creatorEarnings[creator] += creatorAmount;
            treasuryBalance += treasuryAmount;
        } else {
            treasuryBalance += msg.value;
        }

        emit FeeReceived(msg.sender, msg.value, creator);
    }

    /**
     * @notice Receive creation fee (100% treasury).
     */
    function receiveCreationFee() external payable {
        require(msg.value > 0, "No fee sent");
        treasuryBalance += msg.value;
        emit FeeReceived(msg.sender, msg.value, address(0));
    }

    /**
     * @notice Creator claims accumulated earnings.
     */
    function claimCreatorEarnings() external nonReentrant {
        uint256 amount = creatorEarnings[msg.sender];
        require(amount > 0, "No earnings");

        creatorEarnings[msg.sender] = 0;

        (bool success, ) = msg.sender.call{value: amount}("");
        require(success, "Transfer failed");

        emit CreatorClaimed(msg.sender, amount);
    }

    /**
     * @notice Treasury withdraws accumulated platform fees.
     */
    function withdrawTreasury() external onlyOwner nonReentrant {
        uint256 amount = treasuryBalance;
        require(amount > 0, "No balance");

        treasuryBalance = 0;

        (bool success, ) = treasury.call{value: amount}("");
        require(success, "Transfer failed");

        emit TreasuryWithdrawn(treasury, amount);
    }

    function setTreasury(address _treasury) external onlyOwner {
        require(_treasury != address(0), "Invalid treasury");
        treasury = _treasury;
        emit TreasuryUpdated(_treasury);
    }

    function getBalance() external view returns (uint256) {
        return address(this).balance;
    }

    receive() external payable {}
}
