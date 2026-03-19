const { ethers } = require("hardhat");

async function main() {
  const [deployer] = await ethers.getSigners();
  console.log("Deploying with:", deployer.address);
  console.log("Balance:", ethers.formatEther(await ethers.provider.getBalance(deployer.address)), "WLC");

  // 1. Deploy FeeVault
  const FeeVault = await ethers.getContractFactory("TorqrFeeVault");
  const feeVault = await FeeVault.deploy(deployer.address); // treasury = deployer for now
  await feeVault.waitForDeployment();
  console.log("TorqrFeeVault:", await feeVault.getAddress());

  // 2. Deploy BondingCurve
  const BondingCurve = await ethers.getContractFactory("TorqrBondingCurve");
  const bondingCurve = await BondingCurve.deploy(await feeVault.getAddress());
  await bondingCurve.waitForDeployment();
  console.log("TorqrBondingCurve:", await bondingCurve.getAddress());

  // 3. Deploy Factory
  const Factory = await ethers.getContractFactory("TorqrFactory");
  const factory = await Factory.deploy(
    await bondingCurve.getAddress(),
    await feeVault.getAddress()
  );
  await factory.waitForDeployment();
  console.log("TorqrFactory:", await factory.getAddress());

  // 4. Deploy Lock
  const Lock = await ethers.getContractFactory("TorqrLock");
  const lock = await Lock.deploy(await bondingCurve.getAddress());
  await lock.waitForDeployment();
  console.log("TorqrLock:", await lock.getAddress());

  // 5. Configure cross-references
  await bondingCurve.setFactory(await factory.getAddress());
  console.log("BondingCurve.factory set");

  await bondingCurve.setPoolFactory(await factory.getAddress());
  console.log("BondingCurve.poolFactory set");

  await factory.setLockContract(await lock.getAddress());
  console.log("Factory.lockContract set");

  console.log("\n=== Deployment Complete ===");
  console.log({
    FeeVault: await feeVault.getAddress(),
    BondingCurve: await bondingCurve.getAddress(),
    Factory: await factory.getAddress(),
    Lock: await lock.getAddress(),
  });
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
