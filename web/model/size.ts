// Sizes of memory and disks, in GB and TB of 1024 as the systems themselves count them.
const GB = 2 ** 30
const TB = 1024 * GB

const unitOf = (bytes: number): number => bytes < TB ? GB : TB
// 1.8, and from 10 on without a decimal, which nobody needs.
const inUnit = (bytes: number, unit: number): number => Number((bytes / unit).toFixed(bytes / unit < 10 ? 1 : 0))

export const size = (bytes: number): string => `${inUnit(bytes, unitOf(bytes))} ${unitOf(bytes) === GB ? 'GB' : 'TB'}`

// "98 of 125 GB free", and "56 GB of 1.8 TB free" where the rest is small beside the whole.
export function freeOf(total: number, percentUsed: number): string {
  const free = total * (1 - percentUsed / 100)
  return `${unitOf(free) === unitOf(total) ? inUnit(free, unitOf(total)) : size(free)} of ${size(total)} free`
}
