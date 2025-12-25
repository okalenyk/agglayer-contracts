import path = require('path');
import fs = require('fs');
import * as dotenv from 'dotenv';
import hre, { ethers } from 'hardhat';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const SAFE_ADDRESS = '0x75046Aa32C54b058609cc511fdf97AD5a6FDD455';
const TIMELOCK_ADDRESS = '0x65740263F31C17e2b29e993A7507c766b96acA53';

// Minimal Safe ABI
const SAFE_ABI = [
    'function getThreshold() view returns (uint256)',
    'function nonce() view returns (uint256)',
    'function getOwners() view returns (address[])',
    'function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool)',
    'function getTransactionHash(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, uint256 _nonce) view returns (bytes32)',
    'function approveHash(bytes32 hashToApprove)',
    'function approvedHashes(address owner, bytes32 hash) view returns (uint256)',
];

// Timelock ABI for checking operation status
const TIMELOCK_ABI = [
    'function isOperationReady(bytes32 id) view returns (bool)',
    'function isOperationPending(bytes32 id) view returns (bool)',
    'function isOperationDone(bytes32 id) view returns (bool)',
    'function getTimestamp(bytes32 id) view returns (uint256)',
];

async function main() {
    // Read the timelock calldata
    const timelockData = JSON.parse(fs.readFileSync(path.join(__dirname, 'timelock_ger_upgrade.json'), 'utf8'));

    console.log('=== Execute Timelock Upgrade ===\n');
    console.log('Safe Address:', SAFE_ADDRESS);
    console.log('Timelock Address:', TIMELOCK_ADDRESS);
    console.log('Operation ID:', timelockData.operationId);

    // Check timelock status
    const timelock = new ethers.Contract(TIMELOCK_ADDRESS, TIMELOCK_ABI, ethers.provider);
    const [isReady, isPending, isDone, timestamp] = await Promise.all([
        timelock.isOperationReady(timelockData.operationId),
        timelock.isOperationPending(timelockData.operationId),
        timelock.isOperationDone(timelockData.operationId),
        timelock.getTimestamp(timelockData.operationId),
    ]);

    console.log('\nTimelock Status:');
    console.log('  Is Ready:', isReady);
    console.log('  Is Pending:', isPending);
    console.log('  Is Done:', isDone);
    console.log('  Timestamp:', timestamp.toString(), '(' + new Date(Number(timestamp) * 1000).toISOString() + ')');

    if (isDone) {
        console.log('\n✓ Operation already executed!');
        return;
    }

    if (!isReady) {
        const now = Math.floor(Date.now() / 1000);
        const waitTime = Number(timestamp) - now;
        if (waitTime > 0) {
            console.log(`\n⏳ Not ready yet. Wait ${Math.ceil(waitTime / 60)} more minutes.`);
            console.log(`   Ready at: ${new Date(Number(timestamp) * 1000).toISOString()}`);
            return;
        }
    }

    console.log('\n✓ Operation is ready to execute!');

    // Get Safe contract
    const safe = new ethers.Contract(SAFE_ADDRESS, SAFE_ABI, ethers.provider);

    // Get Safe info
    const [threshold, nonce, owners] = await Promise.all([safe.getThreshold(), safe.nonce(), safe.getOwners()]);

    console.log('\nSafe Info:');
    console.log('  Threshold:', threshold.toString());
    console.log('  Nonce:', nonce.toString());

    // Get KMS signers
    const kmsSigners = await (hre as any).getKmsSigners();
    console.log('\nAvailable KMS signers:');
    for (const signer of kmsSigners) {
        const addr = await signer.getAddress();
        const isOwner = owners.map((o: string) => o.toLowerCase()).includes(addr.toLowerCase());
        console.log(' -', addr, isOwner ? '(owner)' : '(not owner)');
    }

    // Transaction parameters - using executeData this time
    const txParams = {
        to: TIMELOCK_ADDRESS,
        value: 0n,
        data: timelockData.executeData, // <-- executeData instead of scheduleData
        operation: 0,
        safeTxGas: 0n,
        baseGas: 0n,
        gasPrice: 0n,
        gasToken: ethers.ZeroAddress,
        refundReceiver: ethers.ZeroAddress,
    };

    // Get the transaction hash from the Safe
    const safeTxHash = await safe.getTransactionHash(
        txParams.to,
        txParams.value,
        txParams.data,
        txParams.operation,
        txParams.safeTxGas,
        txParams.baseGas,
        txParams.gasPrice,
        txParams.gasToken,
        txParams.refundReceiver,
        nonce,
    );
    console.log('\nSafe TX Hash:', safeTxHash);

    // Check which owners have already approved
    console.log('\nApproval status:');
    for (const owner of owners) {
        const approved = await safe.approvedHashes(owner, safeTxHash);
        console.log(' ', owner, approved > 0n ? '✓ approved' : '✗ not approved');
    }

    // Get the first KMS signer that is an owner
    let signer = null;
    let signerAddress = '';
    for (const s of kmsSigners) {
        const addr = await s.getAddress();
        if (owners.map((o: string) => o.toLowerCase()).includes(addr.toLowerCase())) {
            signer = s;
            signerAddress = addr;
            break;
        }
    }

    if (!signer) {
        console.error('\nNo KMS signer is a Safe owner!');
        process.exit(1);
    }

    console.log('\nUsing signer:', signerAddress);

    // Approve hash if not already approved
    const alreadyApproved = await safe.approvedHashes(signerAddress, safeTxHash);
    if (alreadyApproved > 0n) {
        console.log('Already approved by this signer');
    } else {
        console.log('\nApproving hash on-chain...');
        const safeWithSigner = safe.connect(signer);
        const approveTx = await safeWithSigner.approveHash(safeTxHash);
        console.log('Approve TX:', approveTx.hash);
        await approveTx.wait();
        console.log('Hash approved!');
    }

    // Check approvals again
    let approvalCount = 0n;
    console.log('\nUpdated approval status:');
    for (const owner of owners) {
        const approved = await safe.approvedHashes(owner, safeTxHash);
        if (approved > 0n) approvalCount++;
        console.log(' ', owner, approved > 0n ? '✓ approved' : '✗ not approved');
    }

    console.log(`\nApprovals: ${approvalCount}/${threshold}`);

    if (approvalCount >= threshold) {
        console.log('\n✓ Enough approvals! Executing...');

        // Build approval-based signatures
        const approvedOwners = [];
        for (const owner of owners) {
            const approved = await safe.approvedHashes(owner, safeTxHash);
            if (approved > 0n) {
                approvedOwners.push(owner);
            }
        }

        // Sort by address (required by Safe)
        approvedOwners.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));

        // Build signatures - for approved hashes, use r=owner, s=0, v=1
        let signatures = '0x';
        for (const owner of approvedOwners.slice(0, Number(threshold))) {
            const r = ethers.zeroPadValue(owner, 32);
            const s = ethers.zeroPadValue('0x00', 32);
            const v = '01';
            signatures += r.slice(2) + s.slice(2) + v;
        }

        console.log('\nExecuting Safe transaction...');
        const safeWithSigner = safe.connect(signer);
        const execTx = await safeWithSigner.execTransaction(
            txParams.to,
            txParams.value,
            txParams.data,
            txParams.operation,
            txParams.safeTxGas,
            txParams.baseGas,
            txParams.gasPrice,
            txParams.gasToken,
            txParams.refundReceiver,
            signatures,
            { gasLimit: 500000 },
        );
        console.log('Exec TX:', execTx.hash);
        const receipt = await execTx.wait();
        console.log('\n✓ Timelock execute transaction completed!');
        console.log('Block:', receipt.blockNumber);

        // Verify the upgrade
        console.log('\n=== Verifying Upgrade ===');
        const gerProxy = timelockData.gerProxyAddress;
        const expectedImpl = timelockData.newGERImplAddress;

        // Get implementation address from proxy storage slot
        const implSlot = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
        const implStorage = await ethers.provider.getStorage(gerProxy, implSlot);
        const actualImpl = '0x' + implStorage.slice(26);

        console.log('GER Proxy:', gerProxy);
        console.log('Expected Impl:', expectedImpl);
        console.log('Actual Impl:', actualImpl);
        console.log(
            actualImpl.toLowerCase() === expectedImpl.toLowerCase() ? '✓ Upgrade successful!' : '✗ Upgrade failed!',
        );
    } else {
        console.log(`\n⏳ Need ${Number(threshold) - Number(approvalCount)} more approvals.`);
        console.log('Run this script again with a different KMS key (user2).');
    }
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
