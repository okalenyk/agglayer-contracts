import path = require('path');
import fs = require('fs');
import * as dotenv from 'dotenv';
import { ethers } from 'hardhat';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

async function main() {
    const rollupManagerAddress = '0xee9d0b4665d2408F96E7b92d0266Ebf75e7D9cdB';
    const proxyAdminAddress = '0x09eC23e8585b8E8Cf40d425bB1474EF385d9A45C';
    const timelockAddress = '0x65740263f31c17e2b29e993a7507c766b96aca53';
    const newGERImplAddress = '0x64B664dB2330A62f6ff2650953E6bd1F63086b70';
    const timelockDelay = 3600;
    const salt = ethers.ZeroHash;

    // Get GlobalExitRoot proxy address from RollupManager
    const rollupManager = await ethers.getContractAt('PolygonRollupManagerPrevious', rollupManagerAddress);
    const gerProxyAddress = await rollupManager.globalExitRootManager();
    console.log('GlobalExitRoot Proxy:', gerProxyAddress);

    // Get ProxyAdmin interface
    const proxyAdminFactory = await ethers.getContractFactory(
        '@openzeppelin/contracts5/proxy/transparent/ProxyAdmin.sol:ProxyAdmin',
    );

    // Get GER V2 interface for initialize()
    const gerV2Factory = await ethers.getContractFactory('PolygonZkEVMGlobalExitRootV2');
    const initializeData = gerV2Factory.interface.encodeFunctionData('initialize', []);
    console.log('Initialize data:', initializeData);

    // Create upgradeAndCall calldata for ProxyAdmin
    const upgradeAndCallData = proxyAdminFactory.interface.encodeFunctionData('upgradeAndCall', [
        gerProxyAddress, // proxy address
        newGERImplAddress, // new implementation
        initializeData, // initialize call
    ]);
    console.log('\nProxyAdmin.upgradeAndCall calldata:', upgradeAndCallData);

    // Create timelock operation
    // For a single operation, we use schedule/execute (not batch)
    const timelockFactory = await ethers.getContractFactory('PolygonZkEVMTimelock');

    // Calculate operation ID
    const abiEncoded = ethers.AbiCoder.defaultAbiCoder().encode(
        ['address', 'uint256', 'bytes', 'bytes32', 'bytes32'],
        [proxyAdminAddress, 0, upgradeAndCallData, ethers.ZeroHash, salt],
    );
    const operationId = ethers.keccak256(abiEncoded);
    console.log('\nOperation ID:', operationId);

    // Schedule calldata
    const scheduleData = timelockFactory.interface.encodeFunctionData('schedule', [
        proxyAdminAddress, // target
        0, // value
        upgradeAndCallData, // data
        ethers.ZeroHash, // predecessor
        salt, // salt
        timelockDelay, // delay
    ]);

    // Execute calldata
    const executeData = timelockFactory.interface.encodeFunctionData('execute', [
        proxyAdminAddress, // target
        0, // value
        upgradeAndCallData, // data
        ethers.ZeroHash, // predecessor
        salt, // salt
    ]);

    console.log('\n=================================');
    console.log('TIMELOCK SCHEDULE CALLDATA:');
    console.log(scheduleData);
    console.log('\n=================================');
    console.log('TIMELOCK EXECUTE CALLDATA:');
    console.log(executeData);
    console.log('=================================\n');

    // Save to file
    const output = {
        gerProxyAddress,
        newGERImplAddress,
        proxyAdminAddress,
        timelockAddress,
        timelockDelay,
        operationId,
        scheduleData,
        executeData,
        decodedSchedule: {
            target: proxyAdminAddress,
            value: 0,
            data: upgradeAndCallData,
            predecessor: ethers.ZeroHash,
            salt,
            delay: timelockDelay,
        },
    };

    fs.writeFileSync(path.join(__dirname, 'timelock_ger_upgrade.json'), JSON.stringify(output, null, 2));
    console.log('Saved to: upgrade/upgradeBanana/timelock_ger_upgrade.json');

    console.log('\n--- NEXT STEPS ---');
    console.log('1. Submit scheduleData to timelock via multisig (2/4 sigs needed)');
    console.log(`   Target: ${timelockAddress}`);
    console.log('2. Wait 1 hour (3600 seconds)');
    console.log('3. Submit executeData to timelock via multisig');
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
