// 升级信息签名工具。私钥只保存在发布者自己的电脑上（不进仓库），归仓程序里内置公钥，
// 下载 update.json 时同时下载 update.json.sig 并验签，官网被人改了也不会装上假的升级包。
//
//   node tools/sign-update.mjs init           生成密钥对（已有私钥时拒绝覆盖），打印要写进程序的公钥
//   node tools/sign-update.mjs public         重新打印公钥
//   node tools/sign-update.mjs sign <文件>    生成 <文件>.sig（RSA-SHA256，Base64）
//   node tools/sign-update.mjs verify <文件>  用私钥对应的公钥校验 <文件>.sig
//
// 私钥默认位置：%USERPROFILE%\.guicang\update-signing-key.pem（可用环境变量 GUICANG_SIGNING_KEY 指定）。
// 请把私钥备份到安全的地方：丢了以后，新签的升级信息已安装的归仓不会接受，只能让用户手动重装。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const keyFile = process.env.GUICANG_SIGNING_KEY || path.join(os.homedir(), '.guicang', 'update-signing-key.pem');

function privateKey() {
  if (!fs.existsSync(keyFile)) throw new Error('找不到签名私钥 ' + keyFile + '，请先运行 init，或把备份的私钥放回这个位置。');
  return crypto.createPrivateKey(fs.readFileSync(keyFile));
}

// .NET Framework 用 RSAKeyValue XML，macOS Security 框架用 PKCS#1 DER。
export function publicForms(key) {
  const publicKey = crypto.createPublicKey(key);
  const jwk = publicKey.export({ format: 'jwk' });
  const b64 = value => Buffer.from(value, 'base64url').toString('base64');
  return {
    xml: '<RSAKeyValue><Modulus>' + b64(jwk.n) + '</Modulus><Exponent>' + b64(jwk.e) + '</Exponent></RSAKeyValue>',
    pkcs1: publicKey.export({ format: 'der', type: 'pkcs1' }).toString('base64')
  };
}

export function sign(data, key) {
  return crypto.sign('sha256', data, key).toString('base64');
}

export function verify(data, signature, key) {
  return crypto.verify('sha256', data, crypto.createPublicKey(key), Buffer.from(signature.trim(), 'base64'));
}

function printPublic(key) {
  const forms = publicForms(key);
  console.log('Windows（Updater.cs 的 PublicKey）：\n' + forms.xml + '\n');
  console.log('Mac（Updater.swift 的 publicKey）：\n' + forms.pkcs1);
}

function main([command, file]) {
try {
  if (command === 'init') {
    if (fs.existsSync(keyFile)) throw new Error('私钥已存在：' + keyFile + '。不会覆盖，如需查看公钥请运行 public。');
    const { privateKey: created } = crypto.generateKeyPairSync('rsa', { modulusLength: 3072 });
    fs.mkdirSync(path.dirname(keyFile), { recursive: true });
    fs.writeFileSync(keyFile, created.export({ format: 'pem', type: 'pkcs8' }), { flag: 'wx', mode: 0o600 });
    console.log('已生成私钥：' + keyFile + '\n请备份它，不要提交到仓库或发给别人。\n');
    printPublic(created);
  } else if (command === 'public') {
    printPublic(privateKey());
  } else if (command === 'sign' && file) {
    const key = privateKey();
    const data = fs.readFileSync(file);
    const signature = sign(data, key);
    if (!verify(data, signature, key)) throw new Error('签名自检失败。');
    fs.writeFileSync(file + '.sig', signature + '\n');
    console.log('已签名：' + file + '.sig');
  } else if (command === 'verify' && file) {
    if (!verify(fs.readFileSync(file), fs.readFileSync(file + '.sig', 'utf8'), privateKey())) throw new Error('签名不匹配：' + file);
    console.log('签名有效：' + file);
  } else {
    console.log('用法：node tools/sign-update.mjs init | public | sign <文件> | verify <文件>');
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
