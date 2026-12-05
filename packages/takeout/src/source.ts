/** A file to import from: one on disk, chosen in a browser or opened in Node, or one inside a zip. */
export interface SourceFile {
  /** Where it sits in the folder chosen or in its zip, with forward slashes. */
  readonly path: string
  readonly size: number
  /** Its bytes to read in any order, where that costs nothing: a file on disk, or a zip entry stored as it is. */
  blob(): Promise<Blob | null>
  /** Its bytes from the start, a zip entry's inflated. */
  stream(): Promise<ReadableStream<Uint8Array>>
}

export function fileSource(path: string, file: Blob): SourceFile {
  return {
    path: path.replaceAll('\\', '/'),
    size: file.size,
    blob: async () => file,
    stream: async () => file.stream() as ReadableStream<Uint8Array>,
  }
}

export async function readText(source: SourceFile): Promise<string> {
  return new Response(await source.stream()).text()
}
