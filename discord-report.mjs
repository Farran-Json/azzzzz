// Scheduled Discord reports (30-minute intervals; heatmap image once per hour).
import { getStore, process } from "../../cloudflare/src/lib/compat.js";
import feedHandler from "./feed.js";
const send = async (url, content, base, title="AuthenticZ Update") => {
  if (!url || !content) return;
  const description = String(content).slice(0, 3900);
  const r = await fetch(url, {
    method:"POST",
    headers:{"content-type":"application/json"},
    body:JSON.stringify({
      username: title,
      avatar_url: `${base}/logo.png`,
      embeds:[{
        title,
        url: base,
        description,
        color: 0x8b5cf6,
        thumbnail: { url: `${base}/logo.png` },
        footer: { text: "AuthenticZ • Xbox DayZ Server" },
        timestamp: new Date().toISOString()
      }],
      allowed_mentions:{parse:[]}
    })
  });
  if (!r.ok) throw new Error(`Discord webhook returned ${r.status}`);
};
const sendImage = async (url, content, imageBuffer, base) => {
  if (!url || !imageBuffer) return;
  const form = new FormData();
  form.append("payload_json", JSON.stringify({
    username:"AuthenticZ Heatmap",
    avatar_url:`${base}/logo.png`,
    content,
    embeds:[{
      title:"🗺️ AuthenticZ Heatmap",
      url:base,
      description:"Fresh kill locations from the past hour. Red glowing orbs mark each kill.",
      color:0x8b5cf6,
      image:{url:"attachment://hourly-heatmap.svg"},
      thumbnail:{url:`${base}/logo.png`},
      footer:{text:"AuthenticZ • Hourly report"},
      timestamp:new Date().toISOString()
    }],
    allowed_mentions:{parse:[]}
  }));
  form.append("files[0]", new Blob([imageBuffer], {type:"image/svg+xml"}), "hourly-heatmap.svg");
  const r = await fetch(url, {method:"POST", body:form});
  if (!r.ok) throw new Error(`Discord heatmap image upload returned ${r.status}`);
};
const makeHeatmap = async (points, base) => {
  if (!points?.length) return null;
  const size = 1024, scale = size / 15360;
  const circles = points.filter(p=>Array.isArray(p.pos)&&p.pos.length>=2&&Number.isFinite(+p.pos[0])&&Number.isFinite(+p.pos[1]))
    .map(p=>{const x=+p.pos[0]*scale, y=size-(+p.pos[1]*scale); return `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)})"><circle r="20" fill="#ff1717" opacity=".14"/><circle r="13" fill="#ff2424" opacity=".24"/><circle r="8" fill="#ff3030" opacity=".42"/><circle r="4.2" fill="#ff2929" opacity=".95"/><circle r="1.8" fill="#fff1f1" opacity=".98"/></g>`;}).join("");
  if (!circles) return null;
  return new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" fill="#101820"/><image href="${base}/map.jpg" width="${size}" height="${size}" preserveAspectRatio="none"/>${circles}</svg>`);
};
const fmt = n => Number(n||0).toLocaleString("en-GB");
const fingerprint = x => JSON.stringify([x.t,x.killer,x.victim,x.weapon,x.dist,x.pos,x.attacker,x.part,x.dmg]);
const lineKill = k => `• **${k.killer || "Unknown"}** → **${k.victim}**${k.weapon ? ` · ${k.weapon}` : ""}${k.dist != null ? ` · ${k.dist}m` : ""}${k.t ? ` · ${k.t}` : ""}`;
const lineHit = h => `• **${h.attacker}** hit **${h.victim}**${h.part ? ` · ${h.part}` : ""}${h.dmg != null ? ` · ${h.dmg} dmg` : ""}${h.weapon ? ` · ${h.weapon}` : ""}${h.t ? ` · ${h.t}` : ""}`;
export default async () => {
  const WEBHOOKS = { online: process.env.DISCORD_WEBHOOK_ONLINE, kills: process.env.DISCORD_WEBHOOK_KILLFEED, hits: process.env.DISCORD_WEBHOOK_HITFEED, heat: process.env.DISCORD_WEBHOOK_HEATMAP, bounties: process.env.DISCORD_WEBHOOK_BOUNTIES };
  const base = (process.env.SITE_URL || process.env.URL || process.env.DEPLOY_PRIME_URL || "").replace(/\/$/, "");
  if (!base) return;
  // Call the feed handler in-process: /api/feed is session-gated on the Worker, so a self-fetch would always 401.
  const feedRes = await feedHandler();
  if (!feedRes.ok) throw new Error(`Feed request failed ${feedRes.status}`);
  const feed = await feedRes.json();
  if (feed.error) throw new Error(feed.error);
  const store = getStore("discord-reports");
  const saved = await store.get("state", {type:"json"});
  const prior = saved || {kills:[],hits:[],hourlyKills:[]};
  const firstRun = !saved;
  const knownKills = new Set(prior.kills || []), knownHits = new Set(prior.hits || []);
  const freshKills = firstRun ? [] : (feed.kills || []).filter(k=>k.pvp && !knownKills.has(fingerprint(k)));
  const freshHits = firstRun ? [] : (feed.hits || []).filter(h=>!knownHits.has(fingerprint(h)));
  const allKillKeys = [...knownKills, ...(feed.kills||[]).map(fingerprint)].slice(-1500);
  const allHitKeys = [...knownHits, ...(feed.hits||[]).map(fingerprint)].slice(-2500);
  const players = feed.online || [];
  const heatKills=(feed.heat?.kills||[]).length, heatHits=(feed.heat?.hits||[]).length;
  const hourlyKills=[...(prior.hourlyKills||[]),...freshKills.filter(k=>k.pos)];
  const utcMinute=new Date().getUTCMinutes();
  if (utcMinute < 5) {
    const png=await makeHeatmap(hourlyKills, base);
    if (png) await sendImage(WEBHOOKS.heat, `**AuthenticZ hourly map report** • ${hourlyKills.length} kill location${hourlyKills.length===1?"":"s"} recorded in this hour.\nLive map: ${base}`, png, base);
    else await send(WEBHOOKS.heat, `No kill coordinates were recorded during the last hour.\nLive map: ${base}`, base, "AuthenticZ Heatmap");
    prior.hourlyKills=[];
  } else prior.hourlyKills=hourlyKills.slice(-250);
  const bs=getStore("bounties"), list=(await bs.list({prefix:"b/"})).blobs, active=[];
  for(const b of list){const x=await bs.get(b.key,{type:"json"});if(x?.status==="active")active.push(x)}
  active.sort((a,b)=>(b.created||0)-(a.created||0));
  const bountyText=active.length?`**Active AuthenticZ Bounties (${active.length})**\n${active.slice(0,25).map(b=>`• **${b.target}** — £${fmt(b.reward)}${b.reason?` · ${b.reason}`:""} · ID ${b.id}`).join("\n")}${active.length>25?`\n…and ${active.length-25} more`:""}\n\nWebsite: ${base}`:`**AuthenticZ Bounties**\nNo active bounties at report time.\n\nWebsite: ${base}`;
  await send(WEBHOOKS.bounties,bountyText,base,"AuthenticZ Bounties");
  await store.setJSON("state",{kills:allKillKeys,hits:allHitKeys,hourlyKills:prior.hourlyKills||[],ranAt:Date.now()});
};
export const config = { schedule: "*/30 * * * *" };
