// Inspect a specific breed tx + post-tx breeding state on BSC mainnet.
// Run: pnpm hardhat run scripts/check-breed-tx.ts --network bscMainnet
import { ethers } from 'hardhat';
import * as fs from 'node:fs';
import * as path from 'node:path';

const TX = '0x297bf524af376978e16a3698823343cbacf2c1eae425f68f49cae7fa65755f72';
const USER = '0xA48760BBf5e86b18E4faF8228eb9e08a24CB0762';

async function main() {
  const file = path.join(__dirname, '..', 'deployments', 'bscMainnet.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const breedingAddr = data.contracts.PixensBreeding;
  const eggsAddr = data.contracts.PixensEggs;

  console.log('Inspecting tx', TX);
  console.log('───────────────────────────────────────────────────────────');

  const tx = await ethers.provider.getTransaction(TX);
  const receipt = await ethers.provider.getTransactionReceipt(TX);
  if (!tx || !receipt) {
    console.log('Tx or receipt not found.');
    return;
  }

  console.log('Block:           ', receipt.blockNumber);
  console.log('Status:          ', receipt.status === 1 ? 'SUCCESS' : 'REVERTED');
  console.log('Gas used:        ', receipt.gasUsed.toString());
  console.log('From:            ', tx.from);
  console.log('To:              ', tx.to);
  console.log('Value:           ', ethers.formatEther(tx.value), 'BNB');
  console.log('Logs count:      ', receipt.logs.length);

  if (receipt.status !== 1) {
    console.log();
    console.log('Tx reverted. Trying eth_call replay at same block for revert reason...');
    try {
      const result = await ethers.provider.call({
        to: tx.to!,
        from: tx.from,
        data: tx.data,
        value: tx.value,
      }, receipt.blockNumber - 1);
      console.log('Replay result:', result);
    } catch (e: any) {
      console.log('Replay revert reason:', e.shortMessage ?? e.message);
      if (e.data) console.log('  raw data:', e.data);
    }
  }

  console.log();
  console.log('=== Event logs from tx ===');
  for (const log of receipt.logs) {
    console.log(`  ${log.address}  topic0=${log.topics[0]}`);
  }

  console.log();
  console.log('=== Post-tx breeding state ===');
  const breeding = await ethers.getContractAt('PixensBreeding', breedingAddr);
  const stateA = await breeding.breedState(1);
  const stateB = await breeding.breedState(2);
  console.log('  Pixen #1 breedState:', { breedsRemaining: stateA[0].toString(), lastBredAt: stateA[1].toString() });
  console.log('  Pixen #2 breedState:', { breedsRemaining: stateB[0].toString(), lastBredAt: stateB[1].toString() });

  const eggs = await ethers.getContractAt('PixensEggs', eggsAddr);
  const nextEggId = await eggs.nextTokenId();
  console.log('  Eggs.nextTokenId:    ', nextEggId.toString(), '(if user minted 1, this should be 2)');
  const userEggBalance = await eggs.balanceOf(USER);
  console.log('  Eggs.balanceOf(user):', userEggBalance.toString());

  if (userEggBalance > 0n) {
    console.log();
    console.log('=== User\'s eggs ===');
    // Try to find any egg user owns by scanning likely tokenIds (just 1..5 since fresh)
    for (let i = 1; i <= Number(nextEggId) - 1; i++) {
      try {
        const owner = await eggs.ownerOf(i);
        if (owner.toLowerCase() === USER.toLowerCase()) {
          console.log(`  Egg #${i} owned by user`);
        }
      } catch {
        // skip
      }
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
