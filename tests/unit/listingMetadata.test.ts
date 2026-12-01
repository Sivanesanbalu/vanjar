import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Keeps directory-listing metadata (MCP Registry server.json, Claude Code
// plugin files) in sync with package.json so a release can't ship stale versions.

const root = path.resolve(__dirname, '../..');
const readJson = (rel: string) => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));

const pkg = readJson('package.json');
const server = readJson('server.json');
const plugin = readJson('.claude-plugin/plugin.json');
const marketplace = readJson('.claude-plugin/marketplace.json');
const mcp = readJson('.mcp.json');

describe('directory listing metadata', () => {
  it('MCP Registry name matches package.json mcpName and uses the GitHub namespace', () => {
    expect(pkg.mcpName).toBe(server.name);
    // The registry namespace is case-sensitive and must match the GitHub
    // username exactly ("Sivanesanbalu"); lowercase was rejected with 403.
    expect(server.name).toMatch(/^io\.github\.Sivanesanbalu\//);
  });

  it('server.json versions and npm identifier match package.json', () => {
    expect(server.version).toBe(pkg.version);
    expect(server.packages).toHaveLength(1);
    expect(server.packages[0].registryType).toBe('npm');
    expect(server.packages[0].identifier).toBe(pkg.name);
    expect(server.packages[0].version).toBe(pkg.version);
    expect(server.packages[0].transport.type).toBe('stdio');
  });

  it('server.json description fits the registry 100-character limit', () => {
    expect(server.description.length).toBeLessThanOrEqual(100);
  });

  it('Claude Code plugin version matches package.json and marketplace lists it', () => {
    expect(plugin.version).toBe(pkg.version);
    const entry = marketplace.plugins.find((p: { name: string }) => p.name === plugin.name);
    expect(entry?.source).toBe('./');
    expect(fs.existsSync(path.join(root, plugin.icon))).toBe(true);
  });

  it('plugin MCP server launches the published npm package in stdio mode', () => {
    const cfg = mcp.mcpServers.vanjar;
    expect(cfg.command).toBe('npx');
    expect(cfg.args).toContain(`${pkg.name}@latest`);
    expect(cfg.args).toContain('mcp');
  });
});
