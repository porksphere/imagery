/** Lower case without accents, as the server's search folds, so "sao paulo" finds São Paulo. */
export function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
}
