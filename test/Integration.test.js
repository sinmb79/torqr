const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

describe("Integration Tests", function () {
  let factory, bondingCurve, feeVault, lock;
  let owner, creator, buyer;
  let tokenAddress;

  const CREATION_FEE = ethers.parseEther("1");
  const CREATOR_SUPPLY = ethers.parseEther("200000000"); // 200M
  const FOURTEEN_DAYS = 14 * 24 * 60 * 60;

  beforeEach(async function () {
    [owner, creator, buyer] = await ethers.getSigners();

    // Deploy full system
    const FeeVault = await ethers.getContractFactory("TorqrFeeVault");
    feeVault = await FeeVault.deploy(owner.address);

    const BondingCurve = await ethers.getContractFactory("TorqrBondingCurve");
    bondingCurve = await BondingCurve.deploy(await feeVault.getAddress());

    const Factory = await ethers.getContractFactory("TorqrFactory");
    factory = await Factory.deploy(
      await bondingCurve.getAddress(),
      await feeVault.getAddress()
    );

    const Lock = await ethers.getContractFactory("TorqrLock");
    lock = await Lock.deploy(
      await factory.getAddress(),
      await bondingCurve.getAddress()
    );

    // Configure cross-refs
    await bondingCurve.setFactory(await factory.getAddress());
    await bondingCurve.setPoolFactory(await factory.getAddress());
    await factory.setLockContract(await lock.getAddress());

    // Create token
    await factory.connect(creator).createToken(
      "IntegrationToken", "INTG", "Integration test", "img",
      { value: CREATION_FEE }
    );
    const allTokens = await factory.getAllTokens();
    tokenAddress = allTokens[0];
  });

  describe("Creator Lock E2E", function () {
    it("should register lock when creating token", async function () {
      const isLocked = await lock.isLocked(tokenAddress, creator.address);
      expect(isLocked).to.equal(true);

      const info = await lock.getLockInfo(tokenAddress, creator.address);
      expect(info.totalAmount).to.equal(CREATOR_SUPPLY);
      expect(info.duration).to.equal(FOURTEEN_DAYS);
    });

    it("should hold tokens in lock contract, not in creator wallet", async function () {
      const token = await ethers.getContractAt("TorqrToken", tokenAddress);
      const lockBalance = await token.balanceOf(await lock.getAddress());
      const creatorBalance = await token.balanceOf(creator.address);

      expect(lockBalance).to.equal(CREATOR_SUPPLY);
      expect(creatorBalance).to.equal(0);
    });

    it("should allow creator to claim after vesting period", async function () {
      // Advance 14 days
      await time.increase(FOURTEEN_DAYS + 1);

      await lock.connect(creator).claim(tokenAddress);

      const token = await ethers.getContractAt("TorqrToken", tokenAddress);
      const creatorBalance = await token.balanceOf(creator.address);
      expect(creatorBalance).to.equal(CREATOR_SUPPLY);
    });

    it("should allow partial claim at 50% vesting", async function () {
      await time.increase(FOURTEEN_DAYS / 2);

      await lock.connect(creator).claim(tokenAddress);

      const token = await ethers.getContractAt("TorqrToken", tokenAddress);
      const creatorBalance = await token.balanceOf(creator.address);
      const expectedHalf = CREATOR_SUPPLY / 2n;

      // Allow tolerance for block timestamp rounding (~1000 tokens)
      expect(creatorBalance).to.be.closeTo(expectedHalf, ethers.parseEther("1000"));
    });

    it("should have negligible claimable at near-zero time", async function () {
      // Even with small block time passage, claimable should be tiny vs total
      const claimable = await lock.getClaimable(tokenAddress, creator.address);
      // Should be less than 0.01% of total
      expect(claimable).to.be.lt(CREATOR_SUPPLY / 10000n);
    });
  });

  describe("Graduation E2E", function () {
    it("should create AMM pool when graduation threshold is reached", async function () {
      // Lower threshold for testing
      await bondingCurve.setGraduationThreshold(ethers.parseEther("5"));

      // Buy enough to trigger graduation (need >5 WLC after fees in reserve)
      // 1% fee, so we need to send ~5.1 WLC
      await bondingCurve.connect(buyer).buy(tokenAddress, 0, {
        value: ethers.parseEther("6")
      });

      // Check graduated
      const state = await bondingCurve.getCurveState(tokenAddress);
      expect(state.graduated).to.equal(true);

      // Check pool was created
      const poolAddr = await factory.getPool(tokenAddress);
      expect(poolAddr).to.not.equal(ethers.ZeroAddress);

      // Check pool has liquidity
      const pool = await ethers.getContractAt("TorqrPool", poolAddr);
      const [rWLC, rToken] = await pool.getReserves();
      expect(rWLC).to.be.gt(0);
      expect(rToken).to.be.gt(0);
    });

    it("should revert graduation if poolFactory is not set", async function () {
      // Deploy a fresh system without poolFactory
      const FeeVault2 = await ethers.getContractFactory("TorqrFeeVault");
      const fv2 = await FeeVault2.deploy(owner.address);

      const BC2 = await ethers.getContractFactory("TorqrBondingCurve");
      const bc2 = await BC2.deploy(await fv2.getAddress());

      const F2 = await ethers.getContractFactory("TorqrFactory");
      const f2 = await F2.deploy(await bc2.getAddress(), await fv2.getAddress());

      // Set factory but NOT poolFactory
      await bc2.setFactory(await f2.getAddress());
      // poolFactory remains address(0)

      await bc2.setGraduationThreshold(ethers.parseEther("2"));

      // Create token
      await f2.connect(creator).createToken(
        "TestNoPool", "TNP", "test", "img",
        { value: CREATION_FEE }
      );
      const tokens = await f2.getAllTokens();
      const tkAddr = tokens[0];

      // Buy enough to trigger graduation — should revert
      await expect(
        bc2.connect(buyer).buy(tkAddr, 0, {
          value: ethers.parseEther("3")
        })
      ).to.be.revertedWith("Pool factory not configured");
    });

    it("should allow swapping on pool after graduation", async function () {
      await bondingCurve.setGraduationThreshold(ethers.parseEther("5"));

      await bondingCurve.connect(buyer).buy(tokenAddress, 0, {
        value: ethers.parseEther("6")
      });

      const poolAddr = await factory.getPool(tokenAddress);
      const pool = await ethers.getContractAt("TorqrPool", poolAddr);

      // Swap WLC -> token on AMM
      const amountOut = await pool.getAmountOut(true, ethers.parseEther("1"));
      expect(amountOut).to.be.gt(0);

      await pool.connect(buyer).swap(true, 0, 0, {
        value: ethers.parseEther("1")
      });
    });

    it("should block further bonding curve trades after graduation", async function () {
      await bondingCurve.setGraduationThreshold(ethers.parseEther("5"));

      await bondingCurve.connect(buyer).buy(tokenAddress, 0, {
        value: ethers.parseEther("6")
      });

      // Attempt buy on graduated curve
      await expect(
        bondingCurve.connect(buyer).buy(tokenAddress, 0, {
          value: ethers.parseEther("1")
        })
      ).to.be.revertedWith("Already graduated");
    });
  });
});
