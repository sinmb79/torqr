const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("TorqrFeeVault", function () {
  let feeVault;
  let owner, treasury, creator, other;

  beforeEach(async function () {
    [owner, treasury, creator, other] = await ethers.getSigners();

    const FeeVault = await ethers.getContractFactory("TorqrFeeVault");
    feeVault = await FeeVault.deploy(treasury.address);
  });

  describe("Receive Fee (Trading)", function () {
    it("should split fee 70/30 between treasury and creator", async function () {
      const fee = ethers.parseEther("1");

      await feeVault.receiveFee(creator.address, { value: fee });

      const creatorEarnings = await feeVault.creatorEarnings(creator.address);
      const treasuryBalance = await feeVault.treasuryBalance();

      expect(creatorEarnings).to.equal(ethers.parseEther("0.3"));
      expect(treasuryBalance).to.equal(ethers.parseEther("0.7"));
    });

    it("should give 100% to treasury if no creator", async function () {
      const fee = ethers.parseEther("1");

      await feeVault.receiveFee(ethers.ZeroAddress, { value: fee });

      const treasuryBalance = await feeVault.treasuryBalance();
      expect(treasuryBalance).to.equal(fee);
    });
  });

  describe("Receive Creation Fee", function () {
    it("should add 100% to treasury balance", async function () {
      const fee = ethers.parseEther("1");

      await feeVault.receiveCreationFee({ value: fee });

      const treasuryBalance = await feeVault.treasuryBalance();
      expect(treasuryBalance).to.equal(fee);
    });
  });

  describe("Creator Claim", function () {
    it("should allow creator to claim earnings", async function () {
      await feeVault.receiveFee(creator.address, {
        value: ethers.parseEther("10")
      });

      const balanceBefore = await ethers.provider.getBalance(creator.address);
      await feeVault.connect(creator).claimCreatorEarnings();
      const balanceAfter = await ethers.provider.getBalance(creator.address);

      expect(balanceAfter).to.be.gt(balanceBefore);
    });

    it("should reset earnings after claim", async function () {
      await feeVault.receiveFee(creator.address, {
        value: ethers.parseEther("1")
      });

      await feeVault.connect(creator).claimCreatorEarnings();

      const earnings = await feeVault.creatorEarnings(creator.address);
      expect(earnings).to.equal(0);
    });

    it("should fail if no earnings", async function () {
      await expect(
        feeVault.connect(other).claimCreatorEarnings()
      ).to.be.revertedWith("No earnings");
    });
  });

  describe("Treasury Withdrawal", function () {
    it("should allow owner to withdraw treasury", async function () {
      await feeVault.receiveCreationFee({ value: ethers.parseEther("5") });

      const balanceBefore = await ethers.provider.getBalance(treasury.address);
      await feeVault.withdrawTreasury();
      const balanceAfter = await ethers.provider.getBalance(treasury.address);

      expect(balanceAfter).to.be.gt(balanceBefore);
    });

    it("should reject non-owner withdrawal", async function () {
      await feeVault.receiveCreationFee({ value: ethers.parseEther("1") });

      await expect(
        feeVault.connect(other).withdrawTreasury()
      ).to.be.revertedWithCustomError(feeVault, "OwnableUnauthorizedAccount");
    });
  });

  describe("Treasury Update", function () {
    it("should allow owner to update treasury", async function () {
      await feeVault.setTreasury(other.address);
      expect(await feeVault.treasury()).to.equal(other.address);
    });

    it("should reject zero address", async function () {
      await expect(
        feeVault.setTreasury(ethers.ZeroAddress)
      ).to.be.revertedWith("Invalid treasury");
    });
  });
});
