const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

describe("TorqrLock", function () {
  let lock, token;
  let owner, bondingCurve, creator;

  const LOCK_AMOUNT = ethers.parseEther("1000000");
  const SEVEN_DAYS = 7 * 24 * 60 * 60;
  const FOURTEEN_DAYS = 14 * 24 * 60 * 60;
  const THIRTY_DAYS = 30 * 24 * 60 * 60;

  beforeEach(async function () {
    [owner, bondingCurve, creator] = await ethers.getSigners();

    // Deploy token
    const Token = await ethers.getContractFactory("TorqrToken");
    token = await Token.deploy(
      "TestToken", "TEST", "desc", "img",
      ethers.parseEther("10000000"),
      creator.address,
      bondingCurve.address // mint to bonding curve signer
    );

    // Deploy lock with factory=owner, bondingCurve=bondingCurve signer
    const Lock = await ethers.getContractFactory("TorqrLock");
    lock = await Lock.deploy(owner.address, bondingCurve.address);

    // Approve lock to take tokens from bonding curve
    await token.connect(bondingCurve).approve(await lock.getAddress(), LOCK_AMOUNT);
  });

  describe("Lock Tokens", function () {
    it("should lock tokens for 7 days", async function () {
      await lock.connect(bondingCurve).lockTokens(
        await token.getAddress(), creator.address, LOCK_AMOUNT, SEVEN_DAYS
      );

      const info = await lock.getLockInfo(await token.getAddress(), creator.address);
      expect(info.totalAmount).to.equal(LOCK_AMOUNT);
      expect(info.duration).to.equal(SEVEN_DAYS);
      expect(info.claimed).to.equal(0);
      expect(info.exists).to.equal(true);
    });

    it("should reject invalid duration", async function () {
      await expect(
        lock.connect(bondingCurve).lockTokens(
          await token.getAddress(), creator.address, LOCK_AMOUNT, 5 * 24 * 60 * 60
        )
      ).to.be.revertedWith("Invalid duration");
    });

    it("should reject unauthorized caller", async function () {
      await expect(
        lock.connect(creator).lockTokens(
          await token.getAddress(), creator.address, LOCK_AMOUNT, SEVEN_DAYS
        )
      ).to.be.revertedWith("Only factory or bonding curve");
    });

    it("should reject double lock", async function () {
      await lock.connect(bondingCurve).lockTokens(
        await token.getAddress(), creator.address, LOCK_AMOUNT, SEVEN_DAYS
      );

      await token.connect(bondingCurve).approve(await lock.getAddress(), LOCK_AMOUNT);
      await expect(
        lock.connect(bondingCurve).lockTokens(
          await token.getAddress(), creator.address, LOCK_AMOUNT, SEVEN_DAYS
        )
      ).to.be.revertedWith("Already locked");
    });
  });

  describe("Vesting & Claim", function () {
    beforeEach(async function () {
      await lock.connect(bondingCurve).lockTokens(
        await token.getAddress(), creator.address, LOCK_AMOUNT, SEVEN_DAYS
      );
    });

    it("should have 0 claimable at start", async function () {
      const claimable = await lock.getClaimable(await token.getAddress(), creator.address);
      expect(claimable).to.equal(0);
    });

    it("should vest linearly", async function () {
      // Advance 3.5 days (50%)
      await time.increase(SEVEN_DAYS / 2);

      const claimable = await lock.getClaimable(await token.getAddress(), creator.address);
      const expected = LOCK_AMOUNT / 2n;

      // Allow small rounding difference
      expect(claimable).to.be.closeTo(expected, ethers.parseEther("1"));
    });

    it("should be fully claimable after duration", async function () {
      await time.increase(SEVEN_DAYS + 1);

      const claimable = await lock.getClaimable(await token.getAddress(), creator.address);
      expect(claimable).to.equal(LOCK_AMOUNT);
    });

    it("should allow partial claims", async function () {
      await time.increase(SEVEN_DAYS / 2);

      await lock.connect(creator).claim(await token.getAddress());

      const balance = await token.balanceOf(creator.address);
      expect(balance).to.be.gt(0);

      // Claim again after full vesting
      await time.increase(SEVEN_DAYS);

      await lock.connect(creator).claim(await token.getAddress());

      const finalBalance = await token.balanceOf(creator.address);
      expect(finalBalance).to.equal(LOCK_AMOUNT);
    });

    it("should fail if nothing to claim for non-locked user", async function () {
      // 'owner' has no lock, so should fail
      await expect(
        lock.connect(owner).claim(await token.getAddress())
      ).to.be.revertedWith("No lock found");
    });
  });
});
