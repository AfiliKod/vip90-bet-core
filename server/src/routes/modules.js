/**
 * M4 — İstemci menü/yönlendirme için HERKESE AÇIK modül durumu.
 *
 * Yalnızca sunum katmanının ihtiyaç duyduğu alanları verir (id, title,
 * description, available); lisans kaynak/sebep detayı sızmaz. Bir modülün
 * "available" olması = panel anahtarı açık VE lisans geçerli.
 */
import { extensions } from '../extensions/index.js';
import { Router } from 'express';
import { listModules } from '../modules/index.js';
import { isModuleUsable } from '../services/licensing/index.js';

export function createPublicModulesHandler({ listModules: list, isModuleUsable: usable, productModeInfo = req => extensions.productModeInfo(req) }) {
  return async function publicModules(req, res, next) {
    // Mode is tenant-specific: never share a cached response between hosts.
    res.set('Cache-Control', 'no-store');
    let mode;
    try { mode = await productModeInfo(req); } catch (error) { return next(error); }
    try {
      const modules = await list();
      const out = [];
      for (const m of modules) {
        out.push({
          id: m.id,
          title: m.title,
          description: m.description ?? '',
          available: await usable(m.id),
        });
      }
      return res.json({ modules: out, ...mode });
    } catch {
      // Durum bilinemiyorsa boş liste: istemci varsayılan (hepsi açık) davranır,
      // asıl zorlama gate'lerin 503'ünde yaşar.
      return res.json({ modules: [], ...mode });
    }
  };
}

export function createModulesRouter(extensionRegistry = extensions) {
  const r = Router();
  r.get('/', createPublicModulesHandler({ listModules, isModuleUsable, productModeInfo: req => extensionRegistry.productModeInfo(req) }));
  return r;
}

export default createModulesRouter();
