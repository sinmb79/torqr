const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("TorqrPool", function () {
  let pool, token;
  let owner, trader;

  const TOKEN_AMOUNT = ethers.parseEther("100000");
  const WLC_AMOUNT = ethers.parseEther("10");

  beforeEach(async function () {
    [owner, trader] = await ethers.getSigners();

    // Deploy a standalone token for pool testing
    const Token = await ethers.getContractFactory("TorqrToken");
    token = await Token.deploy(
      "TestToken", "TEST", "desc", "img",
      ethers.parseEther("1000000"), // 1M supply
      owner.address,
      owner.address
    );

    // Deploy pool
    const Pool = await ethers.getContractFactory("TorqrPool");
    pool = await Pool.deploy(
      await token.getAddress(),
      "Torqr LP: TEST/WLC",
      "tLP-TEST"
    );

    // Approve pool to take tokens
    await token.approve(await pool.getAddress(), TOKEN_AMOUNT);

    // Initialize pool with liquidity
    await pool.initialize(TOKEN_AMOUNT, { value: WLC_AMOUNT });
  });

  describe("Initialization", function () {
    it("should set correct reserves", async function () {
      const [rWLC, rToken] = await pool.getReserves();
      expect(rWLC).to.equal(WLC_AMOUNT);
      expect(rToken).to.equal(TOKEN_AMOUNT);
    });

    it("should burn all LP tokens", async function () {
      const burnAddress = "0x000000000000000000000000000000000000dEaD";
      const lpBalance = await pool.balanceOf(burnAddress);
      expect(lpBalance).to.be.gt(0);

      // Owner should have 0 LP
      const ownerLP = await pool.balanceOf(owner.address);
      expect(ownerLP).to.equal(0);
    });

    it("should reject double initialization", async function () {
      await token.approve(await pool.getAddress(), TOKEN_AMOUNT);
      await expect(
        pool.initialize(TOKEN_AMOUNT, { value: WLC_AMOUNT })
      ).to.be.revertedWith("Already initialized");
    });
  });

  describe("Swap WLC -> Token", function () {
    it("should swap WLC for tokens", async function () {
      const swapAmount = ethers.parseEther("1");
      const expectedOut = await pool.getAmountOut(true, swapAmount);

      await pool.connect(trader).swap(true, 0, 0, { value: swapAmount });

      const traderBalance = await token.balanceOf(trader.address);
      expect(traderBalance).to.be.gt(0);
    });

    it("should update reserves after swap", async function () {
      const [rWLCBefore, rTokenBefore] = await pool.getReserves();

      await pool.connect(trader).swap(true, 0, 0, {
        value: ethers.parseEther("1")
      });

      const [rWLCAfter, rTokenAfter] = await pool.getReserves();
      expect(rWLCAfter).to.be.gt(rWLCBefore);
      expect(rTokenAfter).to.be.lt(rTokenBefore);
    });

    it("should enforce slippage protection", async function () {
      const hugeMinOut = ethers.parseEther("999999");
      await expect(
        pool.connect(trader).swap(true, 0, hugeMinOut, {
          value: ethers.parseEther("1")
        })
      ).to.be.revertedWith("Slippage exceeded");
    });
  });

  describe("Swap Token -> WLC", function () {
    it("should swap tokens for WLC", async function () {
      // Give trader some tokens
      const sendAmount = ethers.parseEther("10000");
      await token.transfer(trader.address, sendAmount);
      await token.connect(trader).approve(await pool.getAddress(), sendAmount);

      const wlcBefore = await ethers.provider.getBalance(trader.address);

      await pool.connect(trader).swap(false, sendAmount, 0);

      const wlcAfter = await ethers.provider.getBalance(trader.address);
      expect(wlcAfter).to.be.gt(wlcBefore);
    });
  });

  describe("Price Impact", function () {
    it("should have larger price impact for larger trades", async function () {
      const small = ethers.parseEther("0.1");
      const large = ethers.parseEther("5");

      const outSmall = await pool.getAmountOut(true, small);
      const outLarge = await pool.getAmountOut(true, large);

      // Rate for small trade should be better than large trade
      // outSmall/small > outLarge/large (in terms of tokens per WLC)
      const rateSmall = (outSmall * BigInt(1e18)) / small;
      const rateLarge = (outLarge * BigInt(1e18)) / large;

      expect(rateSmall).to.be.gt(rateLarge);
    });
  });
});
