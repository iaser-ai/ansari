import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

/**
 * The app uses `runtimeVersion: { policy: 'fingerprint' }`: an EAS update reaches only the installed
 * builds whose fingerprint equals the tree's. These are the store builds on the `production` channel
 * (v3.5.0, 2026-04-18; EAS build ids iOS 5d49aa3b-a57f-4e6f-b478-5f4a09716b1d,
 * Android dac6e350-b5cc-4ec2-b8f9-fa38285ff1b1). A change to anything the fingerprint covers —
 * including package.json `scripts` — makes every update miss them (#511).
 *
 * When a new store build ships with a deliberately different fingerprint, replace these hashes
 * with that build's.
 */
const STORE_FINGERPRINTS = {
  ios: '4796f760589f1e3805e37b355d72e5985bb9c5b4',
  android: 'eb79bd1a7a30133d3d96052787bf3d94b8fca85f',
} as const

const appRoot = join(__dirname, '..')

function treeFingerprint(platform: keyof typeof STORE_FINGERPRINTS): string {
  const out = execFileSync('npx', ['--no-install', 'expo-updates', 'fingerprint:generate', '--platform', platform], {
    cwd: appRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 110_000,
  })
  const { hash } = JSON.parse(out) as { hash?: unknown }
  if (typeof hash !== 'string') throw new Error(`fingerprint:generate printed no hash for ${platform}`)
  return hash
}

describe('store fingerprint (#511)', () => {
  it.each(Object.keys(STORE_FINGERPRINTS) as (keyof typeof STORE_FINGERPRINTS)[])(
    'the %s fingerprint matches the store build, so EAS updates reach installed apps',
    (platform) => {
      expect(treeFingerprint(platform)).toBe(STORE_FINGERPRINTS[platform])
    },
    120_000,
  )
})
