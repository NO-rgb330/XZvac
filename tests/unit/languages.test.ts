import { describe, expect, it } from 'vitest';
import {
  LANGUAGES,
  PLAIN_TEXT,
  detectLanguage,
  detectLanguageFromContent,
  isKnownLanguage,
  languageLabel,
} from '../../src/lib/languages';

describe('languages: registry', () => {
  it('has unique ids and extensions and clean labels', () => {
    const ids = new Set<string>();
    const exts = new Set<string>();
    for (const def of LANGUAGES) {
      expect(ids.has(def.id), def.id).toBe(false);
      ids.add(def.id);
      expect(def.label.length).toBeGreaterThan(0);
      for (const ext of def.extensions) {
        expect(exts.has(ext), ext).toBe(false);
        exts.add(ext);
      }
    }
    expect(ids.size).toBeGreaterThanOrEqual(75);
    expect(languageLabel('typescript')).toBe('TypeScript');
    expect(languageLabel('cpp')).toBe('C++');
    expect(languageLabel('nope')).toBe('Plain text');
    expect(isKnownLanguage('text')).toBe(true);
    expect(isKnownLanguage('rust')).toBe(true);
    expect(isKnownLanguage('nope')).toBe(false);
  });
});

describe('languages: filename detection', () => {
  it('detects the common languages by extension', () => {
    const cases: Array<[string, string, string]> = [
      ['index.html', 'html', 'HTML'],
      ['app.js', 'javascript', 'JavaScript'],
      ['app.mjs', 'javascript', 'JavaScript'],
      ['main.ts', 'typescript', 'TypeScript'],
      ['view.tsx', 'tsx', 'TSX'],
      ['view.jsx', 'jsx', 'JSX'],
      ['site.css', 'css', 'CSS'],
      ['style.scss', 'scss', 'SCSS'],
      ['script.py', 'python', 'Python'],
      ['main.c', 'c', 'C'],
      ['main.cpp', 'cpp', 'C++'],
      ['README.md', 'markdown', 'Markdown'],
      ['Gemfile.rb', 'ruby', 'Ruby'],
      ['main.go', 'go', 'Go'],
      ['lib.rs', 'rust', 'Rust'],
      ['package.json', 'json', 'JSON'],
      ['config.yml', 'yaml', 'YAML'],
      ['deploy.sh', 'shellscript', 'Shell'],
    ];
    for (const [name, id, label] of cases) {
      const got = detectLanguage(name);
      expect(got.id, name).toBe(id);
      expect(got.label, name).toBe(label);
      expect(got.confidence, name).toBe('high');
      expect(got.source, name).toBe('extension');
    }
  });

  it('recognises well-known filenames without relying on extensions', () => {
    const cases: Array<[string, string, string]> = [
      ['Dockerfile', 'docker', 'Dockerfile'],
      ['Makefile', 'makefile', 'Makefile'],
      ['CMakeLists.txt', 'cmake', 'CMake'],
      ['Cargo.toml', 'toml', 'TOML'],
      ['go.mod', 'go', 'Go'],
      ['/home/user/nginx.conf', 'nginx', 'Nginx'],
      ['.env', 'dotenv', 'dotenv'],
      ['.bashrc', 'shellscript', 'Shell'],
      ['/home/user/dir/Rakefile', 'ruby', 'Ruby'],
    ];
    for (const [name, id, label] of cases) {
      const got = detectLanguage(name);
      expect(got.id, name).toBe(id);
      expect(got.label, name).toBe(label);
      expect(got.source, name).toBe('filename');
    }
  });

  it('uses content only for ambiguous headers', () => {
    expect(detectLanguage('util.h', '#include <vector>\nstd::vector<int> v;\n').id).toBe('cpp');
    expect(detectLanguage('util.h', '#include <stdio.h>\nint main(void) { return 0; }\n').id).toBe('c');
    expect(detectLanguage('view.m', '#import <Foundation/Foundation.h>\n@interface Foo : NSObject\n@end\n').id).toBe('objective-c');
    expect(detectLanguage('script.m', 'const x = 1;\n').id).toBe('objective-c');
    expect(detectLanguage('view.blade.php').id).toBe('blade');
  });
});

describe('languages: content detection', () => {
  it('reads shebangs', () => {
    expect(detectLanguageFromContent('#!/usr/bin/env python3\nprint(1)\n')).toEqual({ id: 'python', confidence: 'high' });
    expect(detectLanguageFromContent('#!/usr/bin/env node\nconsole.log(1)\n')?.id).toBe('javascript');
    expect(detectLanguageFromContent('#!/usr/bin/env ruby\nputs 1\n')?.id).toBe('ruby');
    expect(detectLanguageFromContent('#!/bin/bash\necho hi\n')?.id).toBe('shellscript');
    expect(detectLanguageFromContent('#!/usr/bin/env php\n<?php\n')?.id).toBe('php');
  });

  it('recognises common file shapes by content', () => {
    expect(detectLanguageFromContent('<!DOCTYPE html>\n<html><body>hi</body></html>\n')?.id).toBe('html');
    expect(detectLanguageFromContent('<?xml version="1.0"?>\n<root/>\n')?.id).toBe('xml');
    expect(detectLanguageFromContent('{\n  "name": "x",\n  "version": "1"\n}\n')?.id).toBe('json');
    expect(detectLanguageFromContent('package main\n\nfunc main() {}\n')?.id).toBe('go');
    expect(detectLanguageFromContent('fn main() {\n    println!("hi");\n}\n')?.id).toBe('rust');
    expect(detectLanguageFromContent('def greet(name):\n    return name\n')?.id).toBe('python');
    expect(detectLanguageFromContent('const x = 1;\nexport function hello() { return x; }\n')?.id).toBe('javascript');
    expect(detectLanguageFromContent('export interface User { name: string }\nconst u: User = { name: "a" };\n')?.id).toBe('typescript');
    expect(detectLanguageFromContent('# Heading\n\nSome **bold** text and a [link](https://example.com).\n')?.id).toBe('markdown');
    expect(detectLanguageFromContent('#include <stdio.h>\nint main(void) { return 0; }\n')?.id).toBe('c');
    expect(detectLanguageFromContent('FROM node:20\nRUN npm ci\nCMD ["node", "app.js"]\n')?.id).toBe('docker');
    expect(detectLanguageFromContent('body {\n  color: red;\n}\n')?.id).toBe('css');
    expect(detectLanguageFromContent('SELECT id, name FROM users WHERE active = 1;\n')?.id).toBe('sql');
    expect(detectLanguageFromContent('plain words without any structure\njust two lines\n')).toBeUndefined();
    expect(detectLanguageFromContent('\u0000binary')).toBeUndefined();
  });

  it('falls back to plain text for unknown names and content', () => {
    expect(detectLanguage('notes.unknownext', 'hello world\n')).toEqual(PLAIN_TEXT);
    expect(PLAIN_TEXT).toEqual({ id: 'text', label: 'Plain text', confidence: 'low', source: 'fallback' });
    expect(detectLanguage('README.unknownext', '#!/usr/bin/env python3\nprint(1)\n')).toMatchObject({
      id: 'python',
      source: 'content',
      confidence: 'high',
    });
    expect(detectLanguage('script.txt', '#!/usr/bin/env python3\nprint(1)\n')).toMatchObject({
      id: 'python',
      source: 'content',
    });
    expect(detectLanguage('/home/user/deep/path/app.rs').id).toBe('rust');
  });

  it('only samples the first 8 KB for content detection', () => {
    const long = `${'x'.repeat(9000)}\n<!DOCTYPE html>\n<html></html>\n`;
    expect(detectLanguage('mystery', long).id).toBe('text');
    expect(detectLanguage('mystery', '#!/usr/bin/env python3\n').id).toBe('python');
  });
});
