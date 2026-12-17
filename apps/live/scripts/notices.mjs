import { readFileSync, readdirSync, writeFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
function packagePath(item) {
  const parts = resolve(item).split('/node_modules/');
  if (parts.length < 2) return null;
  const rel = parts.pop().split('/');
  return (
    parts.join('/node_modules/') + '/node_modules/' + rel.slice(0, rel[0].startsWith('@') ? 2 : 1).join('/')
  );
}
export function notices(outputs, live, out) {
  const packages = new Map();
  const filenames = new Set(
    outputs.flatMap((m) => Object.values(m.outputs).flatMap((output) => Object.keys(output.inputs)))
  );
  const base = resolve(live, '../../');
  const folders = new Set(
    [...filenames].map((name) => packagePath(name.replaceAll('\\', '/'))).filter(Boolean)
  );
  folders.add(realpathSync(join(base, 'packages/contracts/node_modules/@openzeppelin/contracts')));
  const project = readFileSync(join(base, 'LICENSE'), 'utf8').trim();
  for (const folder of folders) {
    const pkg = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
    const name = pkg.name + '@' + pkg.version;
    const license = readdirSync(folder)
      .filter((f) => /^(license|licence|copying|notice)(?:\..*)?$/i.test(f))
      .sort();
    const content = license.map((f) => readFileSync(join(folder, f), 'utf8').trim()).join('\n\n');
    const copyright = typeof pkg.author === 'string' ? pkg.author : pkg.author?.name;
    packages.set(
      name,
      name +
        ' · ' +
        (pkg.license || 'See source') +
        '\n' +
        (content ||
          ['https://www.npmjs.com/package/' + pkg.name + '/v/' + pkg.version, copyright]
            .filter(Boolean)
            .join('\n'))
    );
  }
  const body = [
    project,
    'RFC bibliographic records (numbers, titles and years): https://www.rfc-editor.org/rfc-index.xml. Original documents remain with their respective authors and the IETF Trust. No abstracts or document text are bundled.',
    'The following packages contribute to the executable or contract artifacts.',
    ...Array.from(packages.keys())
      .sort()
      .map((name) => packages.get(name)),
  ];
  writeFileSync(
    join(out, 'NOTICE.txt'),
    body.join('\n\n----------------------------------------\n\n') + '\n'
  );
  return packages.size;
}
