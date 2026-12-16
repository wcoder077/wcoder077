// Local preview: README.md at GitHub's profile width, in light and dark.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const port = Number(process.env.PORT ?? 4177);

const pick = (readme, theme) =>
  readme.replace(/<picture>.*?<\/picture>/gs, (block) => {
    const dark = block.match(/srcset="([^"]+)"/)[1];
    const img = block.match(/<img[^>]*>/)[0];
    return theme === 'dark' ? img.replace(/src="[^"]+"/, `src="${dark}"`) : img;
  });

const page = (readme) => `<!doctype html><meta charset="utf-8"><title>README preview</title>
<style>
  body { margin: 0; display: flex; flex-wrap: wrap; font: 16px/1.5 system-ui, sans-serif; }
  section { flex: 1 0 894px; padding: 24px 0; }
  section > div { width: 846px; margin: auto; }
  .light { background: #fff; color: #1f2328; }
  .dark { background: #0d1117; color: #f0f6fc; }
  p { margin: 0 0 16px; } img { max-width: 100%; box-sizing: content-box; }
</style>
<section class="light"><div><p>Light</p>${pick(readme, 'light')}</div></section>
<section class="dark"><div><p>Dark</p>${pick(readme, 'dark')}</div></section>`;

createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  try {
    if (path === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(page(await readFile(new URL('README.md', root), 'utf8')));
    } else if (/^\/profile\/cards\/[\w-]+\.svg$/.test(path)) {
      const svg = await readFile(new URL(`.${path}`, root));
      res.setHeader('Content-Type', 'image/svg+xml');
      res.setHeader('Cache-Control', 'no-store');
      res.end(svg);
    } else {
      res.writeHead(404).end();
    }
  } catch (err) {
    res.writeHead(500).end(String(err));
  }
}).listen(port, '127.0.0.1', () => console.log(`Preview: http://localhost:${port}`));
