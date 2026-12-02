import readXlsxFile, { readSheetNames } from 'read-excel-file/node';
import { parseCompanyWorkbook } from '../../shared/src/firmenliste';
const f = process.argv[2];
const sheets: any = {};
for (const n of await readSheetNames(f)) if (!/^(KB\d|oKB)/.test(n)) sheets[n] = await readXlsxFile(f, { sheet: n });
const r = parseCompanyWorkbook(sheets);
console.log(r.kind, r.stats, r.warnings);
for (const c of r.companies.filter((c) => ['F0018', 'F0077', 'F0609', 'F0074'].includes(c.extra?.extId || '') || c.persons.length > 2).slice(0, 5)) console.log(JSON.stringify(c, null, 1).slice(0, 2500));
console.log(r.companies.filter((c) => c.persons.length).slice(0, 25).map((c) => c.extra?.contactText + '  =>  ' + c.persons.map((p) => [p.title, p.firstName, '/', p.lastName, '(' + p.function + ')', p.email].join(' ')).join(' | ')).join('\n'));
