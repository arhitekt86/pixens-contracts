// PIXENS — PixensPresale.sol partial deploy.
//
// Standalone deploy of just the presale contract. Reads existing
// PixensGenesis address from deployments/<network>.json so the existing
// 8-contract testnet state stays untouched.
//
// TESTNET MODE: stage durations default to 10 MINUTES each so we can
// watch the auto-advance state machine fire end-to-end in a single QA
// session. Mainnet should pass real durations via env vars.
//
// Env knobs:
//   STAGE_DURATION_S       seconds per stage (default 600 = 10 min)
//   STAGE_PRICE_1_USD_E18  USD per token, 18 dec (default 0.018e18)
//   STAGE_PRICE_2_USD_E18  default 0.024e18
//   STAGE_PRICE_3_USD_E18  default 0.030e18
//   STAGE_CAP_1            tokens (18 dec) (default 60_000_000)
//   STAGE_CAP_2            default 80_000_000
//   STAGE_CAP_3            default 60_000_000
//   STAGE_APY_1_BPS        default 10000  (100%)
//   STAGE_APY_2_BPS        default 7500   (75%)
//   STAGE_APY_3_BPS        default 5000   (50%)
//   START_OFFSET_S         seconds to delay stage 1 start (default 0)
//   ORACLE_OVERRIDE        custom oracle address (else autopick by chain)
//
// Usage:
//   pnpm hardhat run scripts/deploy-presale.ts --network bscTestnet

import { ethers, network } from 'hardhat';
import * as fs from 'node:fs';
import * as path from 'node:path';

// Chainlink BNB/USD aggregator addresses (8 decimals).
// https://docs.chain.link/data-feeds/price-feeds/addresses
const ORACLE_BY_CHAIN: Record<number, string> = {
  56: '0x0567F2323251f0Aab15c8dFb1967E4e8A7D42aeE', // BSC mainnet
  97: '0x2514895c72f50D8bd4B4F9b1110F0D6bD2c97526', // BSC testnet
};

async function main() {
  const [deployer] = await ethers.getSigners();
  const balance = await ethers.provider.getBalance(deployer.address);

  const chainId = Number(network.config.chainId ?? 0);
  const netName = network.name;

  console.log('═══════════════════════════════════════════════════════════');
  console.log(`  PIXENS PRESALE — partial deploy → ${netName} (chainId ${chainId})`);
  console.log('═══════════════════════════════════════════════════════════');
  console.log(`Deployer: ${deployer.address}`);
  console.log(`Balance:  ${ethers.formatEther(balance)} BNB`);

  if (balance < ethers.parseEther('0.05')) {
    console.warn('⚠️  Low balance — presale deploy needs ~0.04-0.05 BNB.');
    console.warn('   Top up from https://testnet.bnbchain.org/faucet-smart');
  }

  // === Load existing deployments ===
  const deployFile = path.join(__dirname, '..', 'deployments', `${netName}.json`);
  if (!fs.existsSync(deployFile)) {
    throw new Error(`Missing ${deployFile}. Run pnpm deploy:testnet first to provision the base 8 contracts.`);
  }
  const existing = JSON.parse(fs.readFileSync(deployFile, 'utf8'));
  // R35 finish-deploy.ts writes contracts as plain strings; older deploys
  // wrote `{address, args, ...}` objects. Handle both shapes.
  const rawGenesis = existing.contracts?.PixensGenesis;
  const genesisAddr: string = typeof rawGenesis === 'string'
    ? rawGenesis
    : rawGenesis?.address;
  if (!genesisAddr) throw new Error('PixensGenesis missing from deployments file');
  console.log(`Genesis (NFT gate): ${genesisAddr}`);

  // === Pick oracle ===
  const oracleAddr = process.env.ORACLE_OVERRIDE ?? ORACLE_BY_CHAIN[chainId];
  if (!oracleAddr) {
    throw new Error(`No Chainlink BNB/USD oracle configured for chainId ${chainId}. Set ORACLE_OVERRIDE.`);
  }
  console.log(`Chainlink oracle:   ${oracleAddr}`);

  // === Stage parameters ===
  const stageDuration = BigInt(process.env.STAGE_DURATION_S ?? 600);
  const startOffset = BigInt(process.env.START_OFFSET_S ?? 0);
  const now = BigInt((await ethers.provider.getBlock('latest'))!.timestamp);
  const t0 = now + startOffset;

  const prices: [bigint, bigint, bigint] = [
    BigInt(process.env.STAGE_PRICE_1_USD_E18 ?? ethers.parseUnits('0.018', 18)),
    BigInt(process.env.STAGE_PRICE_2_USD_E18 ?? ethers.parseUnits('0.024', 18)),
    BigInt(process.env.STAGE_PRICE_3_USD_E18 ?? ethers.parseUnits('0.030', 18)),
  ];
  const caps: [bigint, bigint, bigint] = [
    BigInt(process.env.STAGE_CAP_1 ?? ethers.parseEther('60000000')),
    BigInt(process.env.STAGE_CAP_2 ?? ethers.parseEther('80000000')),
    BigInt(process.env.STAGE_CAP_3 ?? ethers.parseEther('60000000')),
  ];
  const apys: [bigint, bigint, bigint] = [
    BigInt(process.env.STAGE_APY_1_BPS ?? 10000),
    BigInt(process.env.STAGE_APY_2_BPS ?? 7500),
    BigInt(process.env.STAGE_APY_3_BPS ?? 5000),
  ];

  console.log('───────────────────────────────────────────────────────────');
  console.log(`Stage duration:  ${stageDuration} s  (${Number(stageDuration) / 60} min)`);
  console.log(`Stage 1: ${ethers.formatEther(caps[0])} tokens @ $${ethers.formatUnits(prices[0], 18)} · APY ${Number(apys[0]) / 100}%`);
  console.log(`Stage 2: ${ethers.formatEther(caps[1])} tokens @ $${ethers.formatUnits(prices[1], 18)} · APY ${Number(apys[1]) / 100}%`);
  console.log(`Stage 3: ${ethers.formatEther(caps[2])} tokens @ $${ethers.formatUnits(prices[2], 18)} · APY ${Number(apys[2]) / 100}%`);
  console.log(`Stage 1 starts:  ${new Date(Number(t0) * 1000).toISOString()}`);
  console.log(`Stage 3 ends:    ${new Date(Number(t0 + stageDuration * 3n) * 1000).toISOString()}`);
  console.log('───────────────────────────────────────────────────────────');

  const stages = [
    { priceUsd_e18: prices[0], cap: caps[0], sold: 0n,
      startsAt: t0,                      endsAt: t0 + stageDuration,       apyBps: apys[0] },
    { priceUsd_e18: prices[1], cap: caps[1], sold: 0n,
      startsAt: t0 + stageDuration,      endsAt: t0 + stageDuration * 2n,  apyBps: apys[1] },
    { priceUsd_e18: prices[2], cap: caps[2], sold: 0n,
      startsAt: t0 + stageDuration * 2n, endsAt: t0 + stageDuration * 3n,  apyBps: apys[2] },
  ];

  console.log('Deploying PixensPresale...');
  const Presale = await ethers.getContractFactory('PixensPresale');
  const presale = await Presale.deploy(genesisAddr, oracleAddr, stages);
  await presale.waitForDeployment();
  const presaleAddr = await presale.getAddress();
  console.log(`  ✓ ${presaleAddr}`);

  // Sanity check live oracle read on testnet (skips on hardhat)
  if (chainId === 56 || chainId === 97) {
    try {
      const livePrice = await presale.bnbUsdPrice_e8();
      console.log(`  Live BNB/USD oracle reads as $${(Number(livePrice) / 1e8).toFixed(2)}`);
    } catch (err) {
      console.warn(`  ⚠️  Oracle read failed: ${(err as Error).message}`);
    }
  }

  // === Persist addresses ===
  // Match the shape the rest of the suite uses (plain string per contract).
  // Stage args + deployedAt are stored under `existing.notes` so the file
  // remains a flat address registry without nested-object inconsistencies.
  existing.contracts.PixensPresale = presaleAddr;
  existing.notes = {
    ...(existing.notes ?? {}),
    presaleDeployedAt: new Date().toISOString(),
    presaleDeployReason: `Partial deploy of PixensPresale.sol — stages ${Number(stageDuration) / 60}min each for testnet QA`,
    presaleConstructorArgs: [genesisAddr, oracleAddr, stages.map((s) => [
      s.priceUsd_e18.toString(),
      s.cap.toString(),
      s.sold.toString(),
      s.startsAt.toString(),
      s.endsAt.toString(),
      s.apyBps.toString(),
    ])],
    presaleStageDurationS: Number(stageDuration),
  };
  fs.writeFileSync(deployFile, JSON.stringify(existing, null, 2) + '\n');
  console.log(`Updated ${deployFile}`);

  // Mirror to frontend addresses.json. Frontend shape is {<chainId>: {Name: addr}}
  const frontAddresses = path.join(__dirname, '..', '..', 'frontend', 'src', 'contracts', 'addresses.json');
  if (fs.existsSync(frontAddresses)) {
    const addrJson = JSON.parse(fs.readFileSync(frontAddresses, 'utf8'));
    const chainKey = String(chainId);
    if (!addrJson[chainKey]) addrJson[chainKey] = {};
    addrJson[chainKey].PixensPresale = presaleAddr;
    fs.writeFileSync(frontAddresses, JSON.stringify(addrJson, null, 2) + '\n');
    console.log(`Mirrored to ${frontAddresses}`);
  } else {
    console.warn(`⚠️  ${frontAddresses} missing — caller must update manually.`);
  }

  console.log('───────────────────────────────────────────────────────────');
  console.log('Verify on BscScan after a couple blocks:');
  console.log(`  npx hardhat verify --network ${netName} ${presaleAddr} \\`);
  console.log(`    "${genesisAddr}" \\`);
  console.log(`    "${oracleAddr}" \\`);
  // Verify with constructor args is awkward for nested struct[] — easier to do via Hardhat's verify --constructor-args file flow.
  console.log(`    (use scripts/verify-presale.ts or pass struct[] via --constructor-args)`);
  console.log('═══════════════════════════════════════════════════════════');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
