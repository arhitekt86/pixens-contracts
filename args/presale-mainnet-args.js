// Constructor args for PixensPresale on BSC mainnet.
// Used with: npx hardhat verify --constructor-args args/presale-mainnet-args.js --network bscMainnet 0x76D430F35f73B6Af8C72BCdF2aF0D40f6478B540
//
// Stage timing reconstructed from deployments/bscMainnet.json `presaleStageWindowsISO`:
//   stage1 starts: 2026-05-10T23:02:32Z (= unix 1778540552, block.timestamp at deploy)
//   stage1 ends:   2026-06-09T23:02:32Z (= unix 1781132552, t0 + 30 days)
//   stage2 ends:   2026-06-29T23:02:32Z (= unix 1782860552, t0 + 50 days)
//   stage3 ends:   2026-07-19T23:02:32Z (= unix 1784588552, t0 + 70 days)

module.exports = [
  '0xA3f51734fF29BF15DCd90529eD22De9F60cF76f0', // genesisAddr (PixensGenesis — NFT gate)
  '0x0567F2323251f0Aab15c8dFb1967E4e8A7D42aeE', // oracleAddr (Chainlink BNB/USD)
  [
    [
      '18000000000000000',         // priceUsd_e18 = 0.018 * 1e18
      '60000000000000000000000000', // cap = 60M * 1e18
      '0',                          // sold = 0
      '1778540552',                 // startsAt (May 10 2026 23:02:32 UTC)
      '1781132552',                 // endsAt   (Jun 09 2026 23:02:32 UTC)
      '10000',                      // apyBps = 100%
    ],
    [
      '24000000000000000',          // priceUsd_e18 = 0.024 * 1e18
      '80000000000000000000000000', // cap = 80M * 1e18
      '0',                          // sold = 0
      '1781132552',                 // startsAt (Jun 09)
      '1782860552',                 // endsAt   (Jun 29)
      '7500',                       // apyBps = 75%
    ],
    [
      '30000000000000000',          // priceUsd_e18 = 0.030 * 1e18
      '60000000000000000000000000', // cap = 60M * 1e18
      '0',                          // sold = 0
      '1782860552',                 // startsAt (Jun 29)
      '1784588552',                 // endsAt   (Jul 19)
      '5000',                       // apyBps = 50%
    ],
  ],
];
