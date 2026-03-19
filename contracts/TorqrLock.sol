// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title TorqrLock
 * @notice Creator token lock with linear vesting.
 *         Inspired by Virtuals Protocol's bonding curve lock system.
 *         Creator's initial purchase is locked for a configurable period
 *         and released linearly over the vesting duration.
 */
contract TorqrLock is ReentrancyGuard {
    struct LockInfo {
        uint256 totalAmount;
        uint256 claimed;
        uint256 startTime;
        uint256 duration; // vesting duration in seconds
        bool exists;
    }

    // token => creator => LockInfo
    mapping(address => mapping(address => LockInfo)) public locks;

    // Allowed lock durations
    uint256 public constant LOCK_7_DAYS = 7 days;
    uint256 public constant LOCK_14_DAYS = 14 days;
    uint256 public constant LOCK_30_DAYS = 30 days;
    uint256 public constant DEFAULT_LOCK_DURATION = 14 days;

    address public factory;
    address public bondingCurve;

    event TokensLocked(
        address indexed token,
        address indexed creator,
        uint256 amount,
        uint256 duration
    );

    event TokensClaimed(
        address indexed token,
        address indexed creator,
        uint256 amount
    );

    modifier onlyAuthorized() {
        require(
            msg.sender == factory || msg.sender == bondingCurve,
            "Only factory or bonding curve"
        );
        _;
    }

    constructor(address _factory, address _bondingCurve) {
        require(_factory != address(0), "Invalid factory");
        require(_bondingCurve != address(0), "Invalid bonding curve");
        factory = _factory;
        bondingCurve = _bondingCurve;
    }

    /**
     * @notice Lock creator's tokens with linear vesting.
     *         Called by Factory at token creation or BondingCurve later.
     * @param token The token address.
     * @param creator The creator (lock beneficiary).
     * @param amount Number of tokens to lock.
     * @param duration Vesting duration (7, 14, or 30 days).
     */
    function lockTokens(
        address token,
        address creator,
        uint256 amount,
        uint256 duration
    ) external onlyAuthorized {
        require(!locks[token][creator].exists, "Already locked");
        require(amount > 0, "Zero amount");
        require(
            duration == LOCK_7_DAYS ||
            duration == LOCK_14_DAYS ||
            duration == LOCK_30_DAYS,
            "Invalid duration"
        );

        // Transfer tokens from caller to this contract
        IERC20(token).transferFrom(msg.sender, address(this), amount);

        locks[token][creator] = LockInfo({
            totalAmount: amount,
            claimed: 0,
            startTime: block.timestamp,
            duration: duration,
            exists: true
        });

        emit TokensLocked(token, creator, amount, duration);
    }

    /**
     * @notice Claim vested tokens.
     */
    function claim(address token) external nonReentrant {
        LockInfo storage lock = locks[token][msg.sender];
        require(lock.exists, "No lock found");

        uint256 claimable = _getClaimable(lock);
        require(claimable > 0, "Nothing to claim");

        lock.claimed += claimable;

        IERC20(token).transfer(msg.sender, claimable);

        emit TokensClaimed(token, msg.sender, claimable);
    }

    function getClaimable(address token, address creator) external view returns (uint256) {
        LockInfo storage lock = locks[token][creator];
        if (!lock.exists) return 0;
        return _getClaimable(lock);
    }

    function getLockInfo(address token, address creator) external view returns (LockInfo memory) {
        return locks[token][creator];
    }

    function isLocked(address token, address creator) external view returns (bool) {
        return locks[token][creator].exists;
    }

    // ======================== Internal ========================

    function _getClaimable(LockInfo storage lock) internal view returns (uint256) {
        if (block.timestamp >= lock.startTime + lock.duration) {
            return lock.totalAmount - lock.claimed;
        }

        uint256 elapsed = block.timestamp - lock.startTime;
        uint256 vested = (lock.totalAmount * elapsed) / lock.duration;

        if (vested <= lock.claimed) return 0;
        return vested - lock.claimed;
    }
}
