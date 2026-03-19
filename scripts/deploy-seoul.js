const { ethers } = require("hardhat");

async function main() {
  const [deployer] = await ethers.getSigners();
  console.log("=== Seoul Mainnet Deployment ===");
  console.log("Deployer:", deployer.address);

  const balance = await ethers.provider.getBalance(deployer.address);
  console.log("Balance:", ethers.formatEther(balance), "WLC");

  if (balance < ethers.parseEther("1")) {
    throw new Error("Insufficient WLC balance for deployment. Need at least 1 WLC.");
  }

  // 1. Deploy FeeVault (treasury = deployer initially)
  console.log("\n[1/4] Deploying TorqrFeeVault...");
  const FeeVault = await ethers.getContractFactory("TorqrFeeVault");
  const feeVault = await FeeVault.deploy(deployer.address);
  await feeVault.waitForDeployment();
  const feeVaultAddr = await feeVault.getAddress();
  console.log("  TorqrFeeVault:", feeVaultAddr);

  // 2. Deploy BondingCurve
  console.log("[2/4] Deploying TorqrBondingCurve...");
  const BondingCurve = await ethers.getContractFactory("TorqrBondingCurve");
  const bondingCurve = await BondingCurve.deploy(feeVaultAddr);
  await bondingCurve.waitForDeployment();
  const bondingCurveAddr = await bondingCurve.getAddress();
  console.log("  TorqrBondingCurve:", bondingCurveAddr);

  // 3. Deploy Factory
  console.log("[3/4] Deploying TorqrFactory...");
  const Factory = await ethers.getContractFactory("TorqrFactory");
  const factory = await Factory.deploy(bondingCurveAddr, feeVaultAddr);
  await factory.waitForDeployment();
  const factoryAddr = await factory.getAddress();
  console.log("  TorqrFactory:", factoryAddr);

  // 4. Deploy Lock (needs factory + bondingCurve)
  console.log("[4/4] Deploying TorqrLock...");
  const Lock = await ethers.getContractFactory("TorqrLock");
  const lock = await Lock.deploy(factoryAddr, bondingCurveAddr);
  await lock.waitForDeployment();
  const lockAddr = await lock.getAddress();
  console.log("  TorqrLock:", lockAddr);

  // 5. Configure cross-references
  console.log("\nConfiguring cross-references...");

  let tx = await bondingCurve.setFactory(factoryAddr);
  await tx.wait();
  console.log("  BondingCurve.factory = Factory");

  tx = await bondingCurve.setPoolFactory(factoryAddr);
  await tx.wait();
  console.log("  BondingCurve.poolFactory = Factory");

  tx = await factory.setLockContract(lockAddr);
  await tx.wait();
  console.log("  Factory.lockContract = Lock");

  // Summary
  const finalBalance = await ethers.provider.getBalance(deployer.address);
  const gasUsed = balance - finalBalance;

  console.log("\n========================================");
  console.log("  DEPLOYMENT COMPLETE - Seoul Mainnet");
  console.log("========================================");
  console.log("TorqrFeeVault:     ", feeVaultAddr);
  console.log("TorqrBondingCurve: ", bondingCurveAddr);
  console.log("TorqrFactory:      ", factoryAddr);
  console.log("TorqrLock:         ", lockAddr);
  console.log("----------------------------------------");
  console.log("Gas used:", ethers.formatEther(gasUsed), "WLC");
  console.log("Remaining balance:", ethers.formatEther(finalBalance), "WLC");
  console.log("========================================");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
