import { type FileGroup as Group, groupFolder as groupFiles } from '@imagery/contracts/files'

export interface DiskFile {
  name: string
  rel: string
  size: number
  mtimeMs: number
  fileId: string
}

export type FileGroup = Group<DiskFile>

export type SecondaryRole = 'paired_video' | 'rendition' | 'adjustments' | 'sidecar'

export function secondaries(group: FileGroup): [SecondaryRole, DiskFile][] {
  const out: [SecondaryRole, DiskFile][] = []
  if (group.pairedVideo) out.push(['paired_video', group.pairedVideo])
  if (group.rendition) out.push(['rendition', group.rendition])
  if (group.adjustments) out.push(['adjustments', group.adjustments])
  if (group.sidecar) out.push(['sidecar', group.sidecar])
  return out
}

export const groupFolder = (files: DiskFile[]): FileGroup[] => groupFiles(files)
