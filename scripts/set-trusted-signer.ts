import { ethers } from 'hardhat';
import addrs from '../deployments/bscTestnet.json';

const TRUSTED_SIGNER = '0xAE32d00189f6aED7a2A4709F4581eB817450Bf5C';

async function main() {
  const [signer] = await ethers.getSigners();
  console.log('Owner:', signer.address);
  console.log('Setting trustedSigner =', TRUSTED_SIGNER);

  const breeding = await ethers.getContractAt('PixensBreeding', (addrs as any).contracts.PixensBreeding.address);
  const tournament = await ethers.getContractAt('PixensTournament', (addrs as any).contracts.PixensTournament.address);
  const vrf = await ethers.getContractAt('PixensVRF', (addrs as any).contracts.PixensVRF.address);

  await (await breeding.setTrustedSigner(TRUSTED_SIGNER)).wait();
  console.log('✓ Breeding');
  await (await tournament.setTrustedSigner(TRUSTED_SIGNER)).wait();
  console.log('✓ Tournament');
  await (await vrf.setTrustedSigner(TRUSTED_SIGNER)).wait();
  console.log('✓ VRF');
}
main().catch((e) => { console.error(e); process.exit(1); });
