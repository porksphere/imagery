// Builds data/places.tsv.gz, the cities Imagery names a photo's place by, from GeoNames' dumps
// (https://download.geonames.org/export/dump/, CC BY 4.0):
//
//   curl -O https://download.geonames.org/export/dump/cities15000.zip && unzip cities15000.zip
//   curl -O https://download.geonames.org/export/dump/admin1CodesASCII.txt
//   curl -O https://download.geonames.org/export/dump/countryInfo.txt
//   node scripts/build-places.ts cities15000.txt admin1CodesASCII.txt countryInfo.txt
//
// Each line: latitude, longitude, city, region, country, tab-separated.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

const [cities, admin1, countries] = process.argv.slice(2)
if (!cities || !admin1 || !countries) throw new Error('usage: build-places.ts cities15000.txt admin1CodesASCII.txt countryInfo.txt')

const regions = new Map<string, string>()
for (const line of readFileSync(admin1, 'utf8').split('\n')) {
  const [code, name] = line.split('\t')
  if (code && name) regions.set(code, name)
}

const nations = new Map<string, string>()
for (const line of readFileSync(countries, 'utf8').split('\n')) {
  if (line.startsWith('#')) continue
  const fields = line.split('\t')
  if (fields[0] && fields[4]) nations.set(fields[0], fields[4])
}

const clean = (s: string) => s.replace(/[\t\n\r]/g, ' ').trim()
const rows: string[] = []
for (const line of readFileSync(cities, 'utf8').split('\n')) {
  const f = line.split('\t')
  if (f.length < 11) continue
  const [name, lat, lon, country, region] = [f[1]!, Number(f[4]), Number(f[5]), f[8]!, f[10]!]
  if (!name || Number.isNaN(lat) || Number.isNaN(lon)) continue
  rows.push(
    [lat.toFixed(4), lon.toFixed(4), clean(name), clean(regions.get(`${country}.${region}`) ?? ''), clean(nations.get(country) ?? country)].join('\t'),
  )
}
rows.sort()
const out = join(import.meta.dirname, '..', 'data', 'places.tsv.gz')
writeFileSync(out, gzipSync(`${rows.join('\n')}\n`, { level: 9 }))
console.log(`${rows.length} places written to ${out}`)
