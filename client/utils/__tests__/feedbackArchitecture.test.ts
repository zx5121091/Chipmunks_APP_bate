import fs from 'node:fs';
import path from 'node:path';

it('keeps speech and vibration behind the shared feedback entry point', () => {
  const client = path.resolve(__dirname, '../..');
  const bypasses: string[] = [];
  function inspect(folder: string) {
    for (const entry of fs.readdirSync(path.join(client, folder), { withFileTypes: true })) {
      const relative = folder + '/' + entry.name;
      if (entry.isDirectory()) {
        if (entry.name !== '__tests__') inspect(relative);
        continue;
      }
      if (!/\.tsx?$/.test(entry.name) || /\.(?:test|spec)\.tsx?$/.test(entry.name)) continue;
      const source = fs.readFileSync(path.join(client, relative), 'utf8');
      if (relative !== 'utils/feedbackPlayback.ts' && /['"]expo-(?:speech|haptics)['"]/.test(source)) {
        bypasses.push(relative);
      }
      if (relative !== 'utils/feedback.ts' && /['"][^'"]*\/feedbackPlayback['"]/.test(source)) {
        bypasses.push(relative);
      }
    }
  }
  ['app', 'components', 'screens', 'hooks', 'utils'].forEach(inspect);
  if (fs.existsSync(path.join(client, 'contexts'))) inspect('contexts');
  expect(bypasses).toEqual([]);
});
