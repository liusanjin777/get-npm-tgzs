import {Dependence, Flag, Pkg} from './typedef';
import fs from 'fs';
import request from 'request';
import {clearDir} from './util';
import {join} from 'path';
import {URL} from 'url';
import crypto from 'crypto';

let succeed_callback: () => void;

const PROXY = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
const REQUEST_TIMEOUT_MS = 60 * 1000; // 每次尝试 60s 超时
const MAX_RETRIES = 3; // 最大重试次数
const REGISTRY_FALLBACKS = ['registry.npmmirror.com', 'registry.yarnpkg.com', 'registry.npmjs.org'];

function buildFallbackUrls(original: string): string[] {
    try {
        const u = new URL(original);
        const hosts = [u.host, ...REGISTRY_FALLBACKS.filter(h => h !== u.host)];
        return hosts.map(h => {
            const alt = new URL(original);
            alt.host = h;
            return alt.toString();
        });
    } catch {
        return [original];
    }
}

function derivePackageNameFromKey(key: string): { nameForFile: string, nameForUrl: string } {
    const parts = key.split('/').filter(Boolean);
    if (parts.length === 0) return { nameForFile: '', nameForUrl: '' };
    const last = parts[parts.length - 1];
    const prev = parts[parts.length - 2] || '';
    const isScoped = prev.startsWith('@');
    const nameForUrl = isScoped ? `${prev}/${last}` : last;
    const nameForFile = last;
    return { nameForFile, nameForUrl };
}

function buildTarballUrl(host: string, packageName: string, version: string): string {
    const isScoped = packageName.startsWith('@');
    const baseName = isScoped ? packageName.split('/')[1] : packageName;
    const pathName = `${packageName}/-/${baseName}-${version}.tgz`;
    return `https://${host}/${pathName}`;
}

function fetchTarballUrlFromMetadata(host: string, packageName: string, version: string): Promise<string | null> {
    return new Promise((resolve) => {
        const metaUrl = `https://${host}/${packageName}`;
        const reqOpts: request.CoreOptions = { timeout: REQUEST_TIMEOUT_MS };
        if (PROXY) reqOpts.proxy = PROXY;
        request(metaUrl, reqOpts, (err, res, body) => {
            if (err || !body) return resolve(null);
            try {
                const json = JSON.parse(body);
                const v = json.versions?.[version];
                const tar = v?.dist?.tarball;
                resolve(typeof tar === 'string' ? tar : null);
            } catch {
                resolve(null);
            }
        });
    });
}

function downloadOnce(url: string, savePath: string, fileName: string): Promise<void> {
    return new Promise((resolve, reject) => {
        const tmpPath = join(savePath, fileName);
        const stream = fs.createWriteStream(tmpPath, {autoClose: true});
        const reqOpts: request.CoreOptions = { timeout: REQUEST_TIMEOUT_MS };
        if (PROXY) reqOpts.proxy = PROXY;

        const r = request(url, reqOpts);
        r.on('error', (err) => {
            try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
            reject(err);
        });
        r.pipe(stream).on('finish', () => {
            resolve();
        }).on('error', (err) => {
            try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
            reject(err);
        });
    });
}

/**
 * 下载tgz文件
 * @param pkg 包信息
 * @param flag 标志对象
 */
async function downloadTgz(pkg: Pkg, flag: Flag) {
    const urls = buildFallbackUrls(String(pkg.resolved));
    let lastErr: any = null;
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        for (const url of urls) {
            try {
                console.log(`尝试(${attempt}/${MAX_RETRIES}) 下载: ${pkg.name} 来自 ${url}`);
                await downloadOnce(url, pkg.savePath, pkg.name);
                const name = pkg.name + '.tgz';
                if (fs.existsSync(join(pkg.savePath, pkg.name))) {
                    fs.renameSync(join(pkg.savePath, pkg.name), join(pkg.savePath, name));
                    flag.success++;
                    downloadEnd(flag, pkg.name);
                } else {
                    flag.total--;
                }
                return;
            } catch (err: any) {
                lastErr = err;
                const code = err?.code || err?.errno || 'UNKNOWN';
                console.log(`下载失败(${attempt}/${MAX_RETRIES}) ${pkg.name} [${code}]，切换镜像或重试...`);
            }
        }
        // 所有镜像都失败时，尝试通过元数据拿真实 tarball URL 再下载一次
        for (const host of REGISTRY_FALLBACKS) {
            const metaTar = await fetchTarballUrlFromMetadata(host, String((pkg as any).__nameForUrl || ''), pkg.version);
            if (metaTar) {
                try {
                    console.log(`通过元数据尝试(${attempt}/${MAX_RETRIES}) 下载: ${pkg.name} 来自 ${metaTar}`);
                    await downloadOnce(metaTar, pkg.savePath, pkg.name);
                    const name = pkg.name + '.tgz';
                    if (fs.existsSync(join(pkg.savePath, pkg.name))) {
                        fs.renameSync(join(pkg.savePath, pkg.name), join(pkg.savePath, name));
                        flag.success++;
                        downloadEnd(flag, pkg.name);
                    } else {
                        flag.total--;
                    }
                    return;
                } catch (err: any) {
                    lastErr = err;
                }
            }
        } 
    }
    flag.failedList.push(pkg.name);
    downloadEnd(flag, pkg.name);
}

/**
 * 下载结束
 * @param flag
 * @param name
 */
function downloadEnd(flag: Flag, name: string) {
    flag.current++;
    console.log(`${flag.current}/${flag.total}---${name}`);
    if (flag.current === flag.total) {
        if (flag.success === flag.total) {
            console.log(flag.total + '个全部下载成功！');
            succeed_callback?.();
        } else {
            console.log(`下载结束，成功${flag.success}个，失败${flag.failedList.length}个：`);
            console.log(flag.failedList);
        }
    }
}

/**
 * 下载
 * @param path 路径
 */
async function download(path: string) {
    if (fs.existsSync(`${path}package-lock.json`)) {
        const {packages} = JSON.parse(
            fs.readFileSync(`${path}package-lock.json`, 'utf-8')) as { packages: Record<string, Dependence> };
        const rawKeys = Object.keys(packages).filter(a => !!a);
        const tgzPath = path + 'tgzs/';
        if (fs.existsSync(tgzPath)) {
            clearDir(tgzPath);
        } else {
            fs.mkdirSync(tgzPath);
        }
        const useDedup = !process.env.NO_DEDUPE;
        let items: Array<{ key: string, dep: Dependence, nameForFile: string, nameForUrl: string, fileSuffix?: string }> = [];
        if (useDedup) {
            // 去重：按 包名(含scope)+版本 作为唯一键，避免重复下载
            const uniqMap = new Map<string, { key: string, dep: Dependence, nameForFile: string, nameForUrl: string }>();
            for (const key of rawKeys) {
                const { nameForFile, nameForUrl } = derivePackageNameFromKey(key);
                const dep = packages[key];
                if (!nameForUrl || !dep?.version) continue;
                const id = `${nameForUrl}@${dep.version}`;
                if (!uniqMap.has(id)) uniqMap.set(id, { key, dep, nameForFile, nameForUrl });
            }
            items = Array.from(uniqMap.values());
            console.log(`共计唯一依赖 ${items.length} 个，开始下载...`);
        } else {
            // 不去重：所有条目都下载，避免文件名冲突，追加路径哈希后缀
            for (const key of rawKeys) {
                const { nameForFile, nameForUrl } = derivePackageNameFromKey(key);
                const dep = packages[key];
                if (!nameForUrl || !dep?.version) continue;
                const fileSuffix = '-' + crypto.createHash('md5').update(key).digest('hex').slice(0, 8);
                items.push({ key, dep, nameForFile, nameForUrl, fileSuffix });
            }
            console.log(`共计原始锁文件条目 ${items.length} 个（未去重），开始下载...`);
        }

        const flag = {
            total: items.length,
            current: 0,
            success: 0,
            failedList: []
        };
        for (const item of items) {
            const { nameForFile, nameForUrl, dep, fileSuffix } = item;
            const base = nameForFile + '-' + (dep.version).replace(/[\\\/:*?\"<>|]/g, "");
            const name = fileSuffix ? base + fileSuffix : base;
            const pkg: Pkg = {
                ...dep,
                savePath: tgzPath,
                name
            };
            if (typeof pkg.resolved === 'undefined' && nameForUrl && dep.version) {
                const primary = buildTarballUrl('registry.npmjs.org', nameForUrl, dep.version);
                (pkg as any).resolved = primary;
            }
            // 供元数据兜底使用
            (pkg as any).__nameForUrl = nameForUrl;
            if (fs.existsSync(join(pkg.savePath, pkg.name)) || fs.existsSync(join(pkg.savePath, pkg.name + '.tgz'))) {
                flag.total--;
                console.log('delete ' + pkg.name);
                continue;
            }
            await downloadTgz(pkg, flag).then();
        }
        if (flag.failedList.length > 0) {
            try {
                fs.writeFileSync(join(tgzPath, 'failed.txt'), flag.failedList.join('\n'), 'utf-8');
                console.log(`已生成失败清单: ${join(tgzPath, 'failed.txt')}`);
            } catch (e) {
                console.log('写入失败清单失败', e);
            }
        }
    }
}

/**
 * 开始下载
 * @param path 存在 package-lock.json 的文件夹路径
 * @param callback 下载成功后回调
 */
export function start(path: string, callback?: () => any) {
    succeed_callback = callback;
    const stats = fs.statSync(path);
    if (stats.isDirectory() && fs.existsSync(path + '/package-lock.json')) {
        download(path);
    }
}

/**
 * 批量下载
 * @param path 存在多个 package-lock.json 的子文件夹的文件夹路径
 */
export function startBatch(path: string) {
    const stats = fs.statSync(path);
    if (stats.isDirectory()) {
        if (fs.existsSync(path + 'package-lock.json')) {
            download(path);
        } else {
            const files = fs.readdirSync(path);
            files.forEach(file => startBatch(`${path}${file}/`));
        }
    }
}