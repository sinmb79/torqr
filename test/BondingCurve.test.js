const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("TorqrBondingCurve", function () {
  let factory, bondingCurve, feeVault, lock;
  let owner, creator, buyer, seller;
  let tokenAddress;

  const CREATION_FEE = ethers.parseEther("1");

  beforeEach(async function () {
    [owner, creator, buyer, seller] = await ethers.getSigners();

    // Deploy system
    const FeeVault = await ethers.getContractFactory("TorqrFeeVault");
    feeVault = await FeeVault.deploy(owner.address);

    const BondingCurve = await ethers.getContractFactory("TorqrBondingCurve");
    bondingCurve = await BondingCurve.deploy(await feeVault.getAddress());

    const Factory = await ethers.getContractFactory("TorqrFactory");
    factory = await Factory.deploy(
      await bondingCurve.getAddress(),
      await feeVault.getAddress()
    );

    await bondingCurve.setFactory(await factory.getAddress());
    await bondingCurve.setPoolFactory(await factory.getAddress());

    const Lock = await ethers.getContractFactory("TorqrLock");
    lock = await Lock.deploy(await factory.getAddress(), await bondingCurve.getAddress());
    await factory.setLockContract(await lock.getAddress());

    // Create a test token
    await factory.connect(creator).createToken(
      "TestToken", "TEST", "desc", "img",
      { value: CREATION_FEE }
    );
    const allTokens = await factory.getAllTokens();
    tokenAddress = allTokens[0];
  });

  describe("Curve State", function () {
    it("should initialize curve correctly", async function () {
      const state = await bondingCurve.getCurveState(tokenAddress);
      expect(state.token).to.equal(tokenAddress);
      expect(state.creator).to.equal(creator.address);
      expect(state.soldSupply).to.equal(0);
      expect(state.graduated).to.equal(false);
      expect(state.exists).to.equal(true);
    });

    it("should return current price at supply=0", async function () {
      const price = await bondingCurve.getCurrentPrice(tokenAddress);
      // At supply=0: Price = A * 0 + B = 100 wei
      expect(price).to.equal(100);
    });
  });

  describe("Buy", function () {
    it("should allow buying tokens", async function () {
      const buyAmount = ethers.parseEther("1"); // 1 WLC

      await bondingCurve.connect(buyer).buy(tokenAddress, 0, { value: buyAmount });

      const token = await ethers.getContractAt("TorqrToken", tokenAddress);
      const balance = await token.balanceOf(buyer.address);
      expect(balance).to.be.gt(0);
    });

    it("should increase price after buy", async function () {
      const priceBefore = await bondingCurve.getCurrentPrice(tokenAddress);

      await bondingCurve.connect(buyer).buy(tokenAddress, 0, {
        value: ethers.parseEther("1")
      });

      const priceAfter = await bondingCurve.getCurrentPrice(tokenAddress);
      expect(priceAfter).to.be.gt(priceBefore);
    });

    it("should update curve state after buy", async function () {
      await bondingCurve.connect(buyer).buy(tokenAddress, 0, {
        value: ethers.parseEther("1")
      });

      const state = await bondingCurve.getCurveState(tokenAddress);
      expect(state.soldSupply).to.be.gt(0);
      expect(state.reserveWLC).to.be.gt(0);
    });

    it("should reject buy with zero WLC", async function () {
      await expect(
        bondingCurve.connect(buyer).buy(tokenAddress, 0, { value: 0 })
      ).to.be.revertedWith("Send WLC");
    });
  });

  describe("Sell", function () {
    it("should allow selling tokens", async function () {
      // Buy first
      await bondingCurve.connect(buyer).buy(tokenAddress, 0, {
        value: ethers.parseEther("1")
      });

      const token = await ethers.getContractAt("TorqrToken", tokenAddress);
      const balance = await token.balanceOf(buyer.address);

      // Approve and sell
      await token.connect(buyer).approve(await bondingCurve.getAddress(), balance);

      const wlcBefore = await ethers.provider.getBalance(buyer.address);
      await bondingCurve.connect(buyer).sell(tokenAddress, balance, 0);
      const wlcAfter = await ethers.provider.getBalance(buyer.address);

      expect(wlcAfter).to.be.gt(wlcBefore);
    });

    it("should decrease sold supply after sell", async function () {
      await bondingCurve.connect(buyer).buy(tokenAddress, 0, {
        value: ethers.parseEther("1")
      });

      const token = await ethers.getContractAt("TorqrToken", tokenAddress);
      const balance = await token.balanceOf(buyer.address);
      await token.connect(buyer).approve(await bondingCurve.getAddress(), balance);

      await bondingCurve.connect(buyer).sell(tokenAddress, balance, 0);

      const state = await bondingCurve.getCurveState(tokenAddress);
      expect(state.soldSupply).to.equal(0);
    });
  });

  describe("Fees", function () {
    it("should send 1% trading fee to vault", async function () {
      const vaultBalanceBefore = await feeVault.getBalance();

      await bondingCurve.connect(buyer).buy(tokenAddress, 0, {
        value: ethers.parseEther("1")
      });

      const vaultBalanceAfter = await feeVault.getBalance();
      const feeCollected = vaultBalanceAfter - vaultBalanceBefore;

      // Fee should be ~1% of 1 WLC = 0.01 WLC
      expect(feeCollected).to.be.closeTo(
        ethers.parseEther("0.01"),
        ethers.parseEther("0.001")
      );
    });
  });

  describe("Progress", function () {
    it("should track graduation progress", async function () {
      const progressBefore = await bondingCurve.getProgress(tokenAddress);
      expect(progressBefore).to.equal(0);

      await bondingCurve.connect(buyer).buy(tokenAddress, 0, {
        value: ethers.parseEther("1")
      });

      const progressAfter = await bondingCurve.getProgress(tokenAddress);
      expect(progressAfter).to.be.gt(0);
    });
  });

  describe("Anti-MEV", function () {
    it("should allow normal buy within block limit", async function () {
      // Verify normal buy works (anti-MEV only blocks >5% of supply per block)
      await bondingCurve.connect(buyer).buy(tokenAddress, 0, {
        value: ethers.parseEther("1")
      });

      const token = await ethers.getContractAt("TorqrToken", tokenAddress);
      const balance = await token.balanceOf(buyer.address);
      expect(balance).to.be.gt(0);
    });
  });
});
