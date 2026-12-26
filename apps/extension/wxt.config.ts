import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  zip: {
    name: 'NoteCatcher-WebClipper',
    artifactTemplate: '{{name}}-{{version}}-{{browser}}.zip',
  },
  manifest: {
    name: 'NoteCatcher Web Clipper',
    description:
      'Capture full web pages or selections as formatted Markdown with images into NoteCatcher (local app or encrypted cloud sync).',
    version: process.env.NOTECATCHER_EXT_VERSION || '0.2.6',
    permissions: ['activeTab', 'scripting', 'storage'],
    host_permissions: ['<all_urls>'],
    icons: {
      16: 'icon/16.png',
      32: 'icon/32.png',
      48: 'icon/48.png',
      128: 'icon/128.png',
    },
    browser_specific_settings: {
      gecko: {
        id: 'notecatcher-clipper@nightranger73.github.io',
        strict_min_version: '121.0',
      },
    },
  },
});
