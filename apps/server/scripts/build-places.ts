// Builds the list of places Imagery names a photo's place by (packages/places), from GeoNames'
// dumps (https://download.geonames.org/export/dump/, CC BY 4.0). The places workflow runs it
// monthly and publishes the result; to build one by hand:
//
//   curl -O https://download.geonames.org/export/dump/cities500.zip && unzip cities500.zip
//   curl -O https://download.geonames.org/export/dump/admin1CodesASCII.txt
//   curl -O https://download.geonames.org/export/dump/countryInfo.txt
//   node scripts/build-places.ts cities500.txt admin1CodesASCII.txt countryInfo.txt places.tsv.gz
//
// Each line: latitude, longitude, name, region, country, population, and X for a district of a city.
import { readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'

const [cities, admin1, countries, output] = process.argv.slice(2)
if (!cities || !admin1 || !countries || !output) {
  throw new Error('usage: build-places.ts cities500.txt admin1CodesASCII.txt countryInfo.txt places.tsv.gz')
}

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
  const [name, lat, lon, code, country, region, population] = [f[1]!, Number(f[4]), Number(f[5]), f[7]!, f[8]!, f[10]!, Number(f[14]) || 0]
  if (!name || Number.isNaN(lat) || Number.isNaN(lon)) continue
  // Abandoned, destroyed and historical places name nothing a photo is taken in now.
  if (code === 'PPLH' || code === 'PPLQ' || code === 'PPLW') continue
  rows.push(
    [
      lat.toFixed(4),
      lon.toFixed(4),
      clean(name),
      clean(regions.get(`${country}.${region}`) ?? ''),
      clean(nations.get(country) ?? country),
      String(population),
      code === 'PPLX' ? 'X' : '',
    ].join('\t'),
  )
}
rows.sort()
writeFileSync(output, gzipSync(`${rows.join('\n')}\n`, { level: 9 }))
console.log(rows.length)
