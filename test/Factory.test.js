const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("TorqrFactory", function () {
  let factory, bondingCurve, feeVault, lock;
  let owner, creator, trader;

  const CREATION_FEE = ethers.parseEther("1");
  const TOTAL_SUPPLY = ethers.parseEther("1000000000"); // 1B
  const CURVE_SUPPLY = ethers.parseEther("800000000");  // 800M
  const CREATOR_SUPPLY = ethers.parseEther("200000000"); // 200M

  beforeEach(async function () {
    [owner, creator, trader] = await ethers.getSigners();

    // Deploy FeeVault
    const FeeVault = await ethers.getContractFactory("TorqrFeeVault");
    feeVault = await FeeVault.deploy(owner.address);

    // Deploy BondingCurve
    const BondingCurve = await ethers.getContractFactory("TorqrBondingCurve");
    bondingCurve = await BondingCurve.deploy(await feeVault.getAddress());

    // Deploy Factory
    const Factory = await ethers.getContractFactory("TorqrFactory");
    factory = await Factory.deploy(
      await bondingCurve.getAddress(),
      await feeVault.getAddress()
    );

    // Configure bonding curve first (needed before Lock deploy)
    await bondingCurve.setFactory(await factory.getAddress());
    await bondingCurve.setPoolFactory(await factory.getAddress());

    // Deploy Lock (needs factory + bondingCurve addresses)
    const Lock = await ethers.getContractFactory("TorqrLock");
    lock = await Lock.deploy(await factory.getAddress(), await bondingCurve.getAddress());

    await factory.setLockContract(await lock.getAddress());
  });

  describe("Token Creation", function () {
    it("should create a token with correct parameters", async function () {
      const tx = await factory.connect(creator).createToken(
        "TestToken", "TEST", "A test token", "https://example.com/img.png",
        { value: CREATION_FEE }
      );

      const receipt = await tx.wait();
      const tokenCount = await factory.getTokenCount();
      expect(tokenCount).to.equal(1);

      const allTokens = await factory.getAllTokens();
      const tokenAddress = allTokens[0];

      const info = await factory.getTokenInfo(tokenAddress);
      expect(info.name).to.equal("TestToken");
      expect(info.symbol).to.equal("TEST");
      expect(info.creator).to.equal(creator.address);
      expect(info.graduated).to.equal(false);
    });

    it("should fail with insufficient creation fee", async function () {
      await expect(
        factory.connect(creator).createToken(
          "TestToken", "TEST", "desc", "img",
          { value: ethers.parseEther("0.5") }
        )
      ).to.be.revertedWith("Insufficient creation fee");
    });

    it("should send creation fee to vault", async function () {
      await factory.connect(creator).createToken(
        "TestToken", "TEST", "desc", "img",
        { value: CREATION_FEE }
      );

      const vaultBalance = await feeVault.getBalance();
      expect(vaultBalance).to.equal(CREATION_FEE);
    });

    it("should allocate 80% to bonding curve", async function () {
      await factory.connect(creator).createToken(
        "TestToken", "TEST", "desc", "img",
        { value: CREATION_FEE }
      );

      const allTokens = await factory.getAllTokens();
      const tokenAddress = allTokens[0];
      const token = await ethers.getContractAt("TorqrToken", tokenAddress);

      const curveBalance = await token.balanceOf(await bondingCurve.getAddress());
      expect(curveBalance).to.equal(CURVE_SUPPLY);
    });

    it("should allocate 20% to lock contract", async function () {
      await factory.connect(creator).createToken(
        "TestToken", "TEST", "desc", "img",
        { value: CREATION_FEE }
      );

      const allTokens = await factory.getAllTokens();
      const tokenAddress = allTokens[0];
      const token = await ethers.getContractAt("TorqrToken", tokenAddress);

      const lockBalance = await token.balanceOf(await lock.getAddress());
      expect(lockBalance).to.equal(CREATOR_SUPPLY);
    });

    it("should refund excess WLC", async function () {
      const balanceBefore = await ethers.provider.getBalance(creator.address);

      await factory.connect(creator).createToken(
        "TestToken", "TEST", "desc", "img",
        { value: ethers.parseEther("2") }
      );

      // Creator should have been charged only 1 WLC (+ gas)
      // Excess 1 WLC should be refunded
      const balanceAfter = await ethers.provider.getBalance(creator.address);
      const spent = balanceBefore - balanceAfter;
      // spent should be close to 1 WLC + gas (much less than 2 WLC)
      expect(spent).to.be.lt(ethers.parseEther("1.1"));
    });
  });
});
