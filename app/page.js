import fs from 'node:fs/promises';
import path from 'node:path';

export default async function HomePage() {
  const html = await fs.readFile(path.join(process.cwd(), 'index.html'), 'utf8');
  return <main dangerouslySetInnerHTML={{ __html: html }} />;
}
