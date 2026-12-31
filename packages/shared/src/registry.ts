import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'ini';
import type { RegistryOptions } from './index';

function readConfig(path: string) {
  const values = new Map<string, string>();
  if (existsSync(path)) {
    for (const [key, value] of Object.entries(
      parse(readFileSync(path, 'utf8')),
    )) {
      if (typeof value === 'string') values.set(key, value);
    }
  }
  return values;
}

export function registryResolver(root: string) {
  const user = readConfig(
    process.env.npm_config_userconfig ||
      process.env.NPM_CONFIG_USERCONFIG ||
      join(homedir(), '.npmrc'),
  );
  const project = readConfig(join(root, '.npmrc'));
  const values = new Map([...user, ...project]);
  const fallback =
    process.env.npm_config_registry ||
    process.env.NPM_CONFIG_REGISTRY ||
    values.get('registry');
  return (name: string): RegistryOptions => {
    const scope = name.startsWith('@') ? name.split('/')[0] : undefined;
    const configured = (scope && values.get(scope + ':registry')) || fallback;
    if (!configured && !values.size) return {};
    const url = new URL(configured || 'https://registry.npmjs.org/');
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error('Invalid npm registry');
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    const registryUrl = url.href;
    // Credentials must match an exact registry host and a containing path.
    for (
      let path = url.pathname;
      path;
      path = path.slice(0, path.lastIndexOf('/', path.length - 2) + 1)
    ) {
      const prefix = '//' + url.host + path + ':';
      for (const [key, scheme] of [
        ['_authToken', 'Bearer'],
        ['_auth', 'Basic'],
      ] as const) {
        const field = prefix + key;
        const raw = values.get(field);
        if (!raw) continue;
        if (url.protocol !== 'https:')
          throw new Error('Registry credentials require HTTPS');
        const token = raw.replace(/\$\{([\w]+)\}/g, (_, variable: string) => {
          if (
            project.has(field) &&
            !/(?:^|_)(?:TOKEN|AUTH|PASSWORD)$/.test(variable)
          )
            throw new Error('Unsupported project credential variable');
          // Never let a checkout redirect arbitrary environment secrets.
          if (
            project.has(field) &&
            !user.has(field) &&
            ![
              'https://registry.npmjs.org/',
              'https://npm.pkg.github.com/',
            ].includes(url.origin + '/') &&
            !Array.from(user.entries()).some(
              ([k, v]) =>
                (k === 'registry' || k.endsWith(':registry')) &&
                v.replace(/\/$/, '') === registryUrl.replace(/\/$/, ''),
            )
          )
            throw new Error(
              'Trust this registry in your user .npmrc before using environment credentials',
            );
          if (!process.env[variable]) throw new Error('Missing npm credential');
          return process.env[variable]!;
        });
        return { registryUrl, authorization: scheme + ' ' + token };
      }
      if (path === '/') break;
    }
    return configured ? { registryUrl } : {};
  };
}
