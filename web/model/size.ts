// Sizes of memory and disks, in GB and TB of 1024 as the systems themselves count them.
const GB = 2 ** 30
const TB = 1024 * GB

const unitOf = (bytes: number): number => bytes < TB ? GB : TB
// 0.05, 1.8, and from 10 on without a decimal, which nobody needs.
function inUnit(bytes: number, unit: number): number {
  const n = bytes / unit
  return Number(n.toFixed(n < 1 ? 2 : n < 10 ? 1 : 0))
}

export const size = (bytes: number): string => `${inUnit(bytes, unitOf(bytes))} ${unitOf(bytes) === GB ? 'GB' : 'TB'}`

// "98 of 125 GB free": both in the unit of the whole.
export const freeOf = (total: number, percentUsed: number): string =>
  `${inUnit(total * (1 - percentUsed / 100), unitOf(total))} of ${size(total)} free`
