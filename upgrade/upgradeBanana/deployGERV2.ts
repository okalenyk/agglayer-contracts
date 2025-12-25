import path = require('path');
import * as dotenv from 'dotenv';
import hre, { ethers } from 'hardhat';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

async function main() {
    const rollupManagerAddress = '0xee9d0b4665d2408F96E7b92d0266Ebf75e7D9cdB';
    const bridgeAddress = '0x7d787a5a6d4cb5eacc90f7fe0889bafd4d715e6b';

    // Get KMS signer via plugin - extends hre
    const [deployer] = await (hre as any).getKmsSigners();
    const deployerAddress = await deployer.getAddress();
    console.log('Deploying with:', deployerAddress);

    const balance = await ethers.provider.getBalance(deployerAddress);
    console.log('Balance:', ethers.formatEther(balance), 'ETH');

    // Deploy PolygonZkEVMGlobalExitRootV2 implementation
    console.log('\nDeploying PolygonZkEVMGlobalExitRootV2...');
    const GERV2Factory = await ethers.getContractFactory('PolygonZkEVMGlobalExitRootV2', deployer);
    const gerV2 = await GERV2Factory.deploy(rollupManagerAddress, bridgeAddress);
    await gerV2.waitForDeployment();

    const implAddress = await gerV2.getAddress();
    console.log('\n=================================');
    console.log('PolygonZkEVMGlobalExitRootV2 deployed to:', implAddress);
    console.log('=================================');

    console.log('\nVerify with:');
    console.log(`npx hardhat verify --network sepolia ${implAddress} ${rollupManagerAddress} ${bridgeAddress}`);
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
