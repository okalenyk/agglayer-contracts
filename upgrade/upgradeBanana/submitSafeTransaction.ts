import path = require('path');
import fs = require('fs');
import * as dotenv from 'dotenv';
import hre, { ethers } from 'hardhat';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

// Safe Transaction Service API for Sepolia
const SAFE_TX_SERVICE = 'https://safe-transaction-sepolia.safe.global';
const SAFE_ADDRESS = '0x75046Aa32C54b058609cc511fdf97AD5a6FDD455';
const TIMELOCK_ADDRESS = '0x65740263F31C17e2b29e993A7507c766b96acA53';

// Safe domain and type hashes
const DOMAIN_SEPARATOR_TYPEHASH = '0x47e79534a245952e8b16893a336b85a3d9ea9fa8c573f3d803afb92a79469218';
const SAFE_TX_TYPEHASH = '0xbb8310d486368db6bd6f849402fdd73ad53d316b5a4b2644ad6efe0f941286d8';

interface SafeTransaction {
    to: string;
    value: string;
    data: string;
    operation: number;
    safeTxGas: string;
    baseGas: string;
    gasPrice: string;
    gasToken: string;
    refundReceiver: string;
    nonce: number;
}

async function getSafeNonce(): Promise<number> {
    const response = await fetch(`${SAFE_TX_SERVICE}/api/v1/safes/${SAFE_ADDRESS}/`, {
        redirect: 'follow',
    });
    const data = await response.json();
    console.log('Safe info:', JSON.stringify(data, null, 2));
    return data.nonce;
}

async function getTransactionHash(tx: SafeTransaction, chainId: bigint): Promise<string> {
    const domainSeparator = ethers.keccak256(
        ethers.AbiCoder.defaultAbiCoder().encode(
            ['bytes32', 'uint256', 'address'],
            [DOMAIN_SEPARATOR_TYPEHASH, chainId, SAFE_ADDRESS],
        ),
    );

    const safeTxHash = ethers.keccak256(
        ethers.AbiCoder.defaultAbiCoder().encode(
            [
                'bytes32',
                'address',
                'uint256',
                'bytes32',
                'uint8',
                'uint256',
                'uint256',
                'uint256',
                'address',
                'address',
                'uint256',
            ],
            [
                SAFE_TX_TYPEHASH,
                tx.to,
                tx.value,
                ethers.keccak256(tx.data),
                tx.operation,
                tx.safeTxGas,
                tx.baseGas,
                tx.gasPrice,
                tx.gasToken,
                tx.refundReceiver,
                tx.nonce,
            ],
        ),
    );

    return ethers.keccak256(ethers.concat(['0x1901', domainSeparator, safeTxHash]));
}

async function main() {
    // Read the timelock calldata
    const timelockData = JSON.parse(fs.readFileSync(path.join(__dirname, 'timelock_ger_upgrade.json'), 'utf8'));

    console.log('=== Submitting Safe Transaction ===\n');
    console.log('Safe Address:', SAFE_ADDRESS);
    console.log('Timelock Address:', TIMELOCK_ADDRESS);
    console.log('Operation ID:', timelockData.operationId);

    // Get KMS signers
    const kmsSigners = await (hre as any).getKmsSigners();
    console.log('\nAvailable KMS signers:');
    for (const signer of kmsSigners) {
        const addr = await signer.getAddress();
        console.log(' -', addr);
    }

    // Get current nonce
    const nonce = await getSafeNonce();
    console.log('\nCurrent Safe nonce:', nonce);

    // Build Safe transaction
    const safeTx: SafeTransaction = {
        to: TIMELOCK_ADDRESS,
        value: '0',
        data: timelockData.scheduleData,
        operation: 0, // Call
        safeTxGas: '0',
        baseGas: '0',
        gasPrice: '0',
        gasToken: ethers.ZeroAddress,
        refundReceiver: ethers.ZeroAddress,
        nonce,
    };

    // Get chain ID
    const network = await ethers.provider.getNetwork();
    const chainId = network.chainId;
    console.log('Chain ID:', chainId);

    // Calculate transaction hash
    const txHash = await getTransactionHash(safeTx, chainId);
    console.log('Safe TX Hash:', txHash);

    // Sign with first KMS signer (user1)
    const signer = kmsSigners[0];
    const signerAddress = await signer.getAddress();
    console.log('\nSigning with:', signerAddress);

    // Sign the hash (Safe expects EIP-191 personal sign)
    const signature = await signer.signMessage(ethers.getBytes(txHash));
    console.log('Signature:', signature);

    // Adjust signature for Safe (v += 4 for eth_sign)
    const sig = ethers.Signature.from(signature);
    const adjustedV = sig.v + 4;
    const adjustedSig = ethers.concat([sig.r, sig.s, ethers.toBeHex(adjustedV, 1)]);
    console.log('Adjusted signature:', adjustedSig);

    // Propose transaction to Safe Transaction Service
    const proposeBody = {
        to: safeTx.to,
        value: safeTx.value,
        data: safeTx.data,
        operation: safeTx.operation,
        safeTxGas: safeTx.safeTxGas,
        baseGas: safeTx.baseGas,
        gasPrice: safeTx.gasPrice,
        gasToken: safeTx.gasToken,
        refundReceiver: safeTx.refundReceiver,
        nonce: safeTx.nonce,
        contractTransactionHash: txHash,
        sender: signerAddress,
        signature: adjustedSig,
    };

    console.log('\nSubmitting to Safe Transaction Service...');
    const response = await fetch(`${SAFE_TX_SERVICE}/api/v1/safes/${SAFE_ADDRESS}/multisig-transactions/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(proposeBody),
        redirect: 'follow',
    });

    if (response.ok) {
        console.log('\n✓ Transaction proposed successfully!');
        console.log(`\nView at: https://app.safe.global/transactions/queue?safe=sep:${SAFE_ADDRESS}`);
        console.log('\nNext: Get a second signature from user2 or user3');
    } else {
        const error = await response.text();
        console.error('\n✗ Failed to propose transaction:');
        console.error(response.status, error);
    }
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
