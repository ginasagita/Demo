import React, { useEffect, useMemo, useState } from "react";
import { BarChart, Bar, XAxis, YAxis, Tooltip, Legend, CartesianGrid, ResponsiveContainer, LineChart, Line, PieChart, Pie, Cell } from "recharts";

/**
 * HALAMAN: Dashboard Kepuasan Tenant
 * Framework: React (dapat dipakai di Next.js, CRA, Vite)
 * Styling: TailwindCSS (opsional; class tetap aman meski Tailwind belum terpasang)
 * Charting: recharts
 *
 * Cara pakai (opsi produksi, data langsung dari Typeform):
 * 1) Tambah route server (Next.js) untuk memanggil API Typeform tanpa mengekspos token ke browser.
 *    Buat file: /pages/api/typeform.js (lihat cuplikan kode di bagian paling bawah file ini).
 * 2) Set environment variable di server: TYPEFORM_TOKEN (Bearer token dari Typeform), dan FORM_ID.
 * 3) Deploy. Komponen ini akan memanggil /api/typeform?from=YYYY-MM-DD&to=YYYY-MM-DD dan menampilkan grafik.
 *
 * Cara pakai (opsi demo/mock):
 * - Ubah DEFAULT_MODE ke "mock" untuk melihat contoh grafik dengan data tiruan.
 *
 * Catatan skema:
 * - Komponen ini mengelompokkan respon berdasarkan "segment" (Top management, PIC/GA, Visitor, Karyawan).
 * - Segment bisa diambil dari: hidden.segment (Typeform hidden field) ATAU jawaban multiple-choice berlabel "Segment"/"Segmen".
 * - Nilai kepuasan diambil dari jawaban bertipe rating/opinion_scale/number pada rentang 1–5 (atau 1–10 lalu dinormalisasi ke 1–5).
 * - Jika Anda punya fieldRef pasti untuk pertanyaan kepuasan, isi di SATISFACTION_FIELD_REFS.
 */

// --- KONFIGURASI ---
const DEFAULT_MODE: "live" | "mock" = "mock"; // ganti ke "live" jika API route sudah siap
const TARGETS: Record<string, number> = {
  "Top management": 31,
  "PIC/GA": 31,
  Visitor: 100,
  Karyawan: 30, // per PT/Tenant (target per-tenant ditunjukkan di tabel)
};

// Jika Anda tahu fieldRef spesifik untuk pertanyaan kepuasan, taruh di sini
const SATISFACTION_FIELD_REFS = ["kepuasan", "satisfaction", "overall_satisfaction"];

// Nama segmen yang diizinkan
const SEGMENTS = ["Top management", "PIC/GA", "Visitor", "Karyawan"] as const;
type Segment = (typeof SEGMENTS)[number];

// --- TIPE DATA MINIMAL ---
interface TypeformAnswerField {
  id?: string;
  ref?: string;
  type?: string;
}

interface TypeformAnswer {
  type: string; // "number" | "choice" | "opinion_scale" | "rating" | ...
  number?: number;
  choice?: { label?: string; labels?: string[] };
  field: TypeformAnswerField;
}

interface TypeformResponseItem {
  token?: string;
  submitted_at?: string; // ISO date
  hidden?: Record<string, string | undefined>;
  answers?: TypeformAnswer[];
}

// Data masak untuk chart
interface CleanRow {
  submittedAt: Date;
  segment: Segment;
  tenant?: string;
  score: number; // 1..5
}

// --- UTILITAS ---
function parseDateOnly(d: Date) {
  const y = d.getFullYear();
  const m = `${d.getMonth() + 1}`.padStart(2, "0");
  const day = `${d.getDate()}`.padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function startOfNDaysAgo(days: number) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - days);
  return d;
}

function clampTo1to5(x: number) {
  if (x < 1) return 1;
  if (x > 5) return 5;
  return x;
}

function guessSegment(item: TypeformResponseItem): Segment | null {
  // 1) Hidden field, mis. ?segment=Visitor saat embed Typeform
  const fromHidden = (item.hidden?.segment || item.hidden?.Segment || item.hidden?.segmen || item.hidden?.Segmen) as string | undefined;
  if (fromHidden) {
    const normalized = normalizeSegment(fromHidden);
    if (normalized) return normalized;
  }
  // 2) Jawaban multiple choice berlabel segmen
  const segAnswer = item.answers?.find((a) => a.type === "choice" && (a.choice?.label || "").length > 0);
  if (segAnswer?.choice?.label) {
    const normalized = normalizeSegment(segAnswer.choice.label);
    if (normalized) return normalized;
  }
  return null;
}

function normalizeSegment(label: string): Segment | null {
  const v = label.trim().toLowerCase();
  if (v.includes("top") && v.includes("management")) return "Top management";
  if (v.includes("pic") || v.includes("ga")) return "PIC/GA";
  if (v.includes("visitor") || v.includes("pengunjung")) return "Visitor";
  if (v.includes("karyawan") || v.includes("employee")) return "Karyawan";
  return null;
}

function guessTenant(item: TypeformResponseItem): string | undefined {
  return item.hidden?.tenant || item.hidden?.Tenant || item.hidden?.pt || item.hidden?.PT || undefined;
}

function pickSatisfactionScore(answers: TypeformAnswer[] | undefined): number | null {
  if (!answers || answers.length === 0) return null;

  // 1) Cari berdasarkan fieldRef yang diketahui
  for (const ref of SATISFACTION_FIELD_REFS) {
    const a = answers.find((x) => (x.field.ref || "").toLowerCase() === ref.toLowerCase());
    if (a) {
      const score = answerToScore(a);
      if (score != null) return score;
    }
  }

  // 2) Ambil jawaban pertama yang berupa rating/opinion_scale/number dan terletak pada range 1..10
  for (const a of answers) {
    const score = answerToScore(a);
    if (score != null) return score;
  }

  return null;
}

function answerToScore(a: TypeformAnswer): number | null {
  if (a.type === "number" && typeof a.number === "number") {
    // Jika 1..10, normalisasi ke 1..5
    const n = a.number;
    if (n >= 1 && n <= 5) return clampTo1to5(n);
    if (n >= 1 && n <= 10) return clampTo1to5(Math.round(n / 2));
  }
  if ((a.type === "opinion_scale" || a.type === "rating") && typeof a.number === "number") {
    const n = a.number;
    if (n >= 1 && n <= 5) return clampTo1to5(n);
    if (n >= 1 && n <= 10) return clampTo1to5(Math.round(n / 2));
  }
  return null;
}

function buildCleanRows(items: TypeformResponseItem[]): CleanRow[] {
  const rows: CleanRow[] = [];
  for (const it of items) {
    const segment = guessSegment(it);
    if (!segment) continue; // abaikan respon tanpa segmen

    const score = pickSatisfactionScore(it.answers);
    if (score == null) continue; // abaikan jika tak ada skor

    rows.push({
      submittedAt: it.submitted_at ? new Date(it.submitted_at) : new Date(),
      segment,
      tenant: guessTenant(it),
      score,
    });
  }
  return rows;
}

function groupBy<T, K extends string | number>(arr: T[], keyFn: (x: T) => K) {
  const m = new Map<K, T[]>();
  for (const item of arr) {
    const k = keyFn(item);
    const list = m.get(k) || [];
    list.push(item);
    m.set(k, list);
  }
  return m;
}

// --- DATA MOCK UNTUK DEMO ---
function generateMockResponses(from: Date, to: Date, perDay = 18): TypeformResponseItem[] {
  const days = Math.ceil((to.getTime() - from.getTime()) / (1000 * 3600 * 24));
  const segments: Segment[] = ["Top management", "PIC/GA", "Visitor", "Karyawan"];
  const tenants = ["PT Nusantara Abadi", "PT Tunas Jaya", "CV Sinar Maju", "PT Mapan Sentosa", "PT Sahabat Kita"];

  const items: TypeformResponseItem[] = [];
  for (let d = 0; d <= days; d++) {
    const date = new Date(from.getTime());
    date.setDate(from.getDate() + d);
    const nToday = Math.max(4, Math.round(perDay + (Math.sin(d / 3) * perDay) / 4));
    for (let i = 0; i < nToday; i++) {
      const seg = segments[Math.floor(Math.random() * segments.length)];
      const scoreRaw = 1 + Math.random() * 4; // 1..5
      const bias = seg === "Visitor" ? 0.3 : seg === "Top management" ? 0.6 : 0.4;
      const score = clampTo1to5(Math.round(scoreRaw + bias));
      const tenant = seg === "Karyawan" ? tenants[Math.floor(Math.random() * tenants.length)] : undefined;
      items.push({
        submitted_at: new Date(date.getTime() + Math.random() * 3600 * 1000 * 8).toISOString(),
        hidden: { segment: seg, tenant },
        answers: [{ type: "rating", number: score, field: { ref: "kepuasan" } }],
      });
    }
  }
  return items;
}

// --- KOMPONEN UTAMA ---
export default function TenantSatisfactionDashboard() {
  const [mode, setMode] = useState<"live" | "mock">(DEFAULT_MODE);
  const [from, setFrom] = useState<Date>(startOfNDaysAgo(30));
  const [to, setTo] = useState<Date>(new Date());
  const [rows, setRows] = useState<CleanRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tenantFilter, setTenantFilter] = useState<string>("Semua Tenant");

  useEffect(() => {
    (async () => {
      setLoading(true);
      setError(null);
      try {
        if (mode === "mock") {
          const items = generateMockResponses(from, to);
          setRows(buildCleanRows(items));
        } else {
          const q = new URLSearchParams({ from: parseDateOnly(from), to: parseDateOnly(to) });
          const resp = await fetch(`/api/typeform?${q.toString()}`);
          if (!resp.ok) throw new Error(`API error: ${resp.status}`);
          const json = await resp.json(); // { items: TypeformResponseItem[] }
          const items: TypeformResponseItem[] = json.items || [];
          setRows(buildCleanRows(items));
        }
      } catch (e: any) {
        setError(e?.message || "Terjadi kesalahan memuat data");
        setRows([]);
      } finally {
        setLoading(false);
      }
    })();
  }, [mode, from, to]);

  // Filter tenant (khusus segmen Karyawan)
  const filteredRows = useMemo(() => {
    if (tenantFilter === "Semua Tenant") return rows;
    return rows.filter((r) => r.segment !== "Karyawan" || r.tenant === tenantFilter);
  }, [rows, tenantFilter]);

  // Agregasi per segmen
  const bySegment = useMemo(() => {
    const m = groupBy(filteredRows, (r) => r.segment);
    const res: { segment: Segment; count: number; avg: number; dist: Record<number, number> }[] = [];
    for (const seg of SEGMENTS) {
      const list = m.get(seg) || [];
      let sum = 0;
      const dist: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
      for (const r of list) {
        sum += r.score;
        dist[r.score as 1 | 2 | 3 | 4 | 5] += 1;
      }
      const avg = list.length ? +(sum / list.length).toFixed(2) : 0;
      res.push({ segment: seg, count: list.length, avg, dist });
    }
    return res;
  }, [filteredRows]);

  // Tren waktu (rata-rata harian)
  const byDay = useMemo(() => {
    const m = groupBy(filteredRows, (r) => parseDateOnly(r.submittedAt));
    const arr = Array.from(m.entries()).map(([day, list]) => {
      const avg = list.reduce((a, b) => a + b.score, 0) / list.length;
      return { day, avg: +avg.toFixed(2), n: list.length };
    });
    // urutkan tanggal
    arr.sort((a, b) => (a.day < b.day ? -1 : 1));
    return arr;
  }, [filteredRows]);

  // Daftar tenant (khusus segmen Karyawan)
  const tenantStats = useMemo(() => {
    const list = filteredRows.filter((r) => r.segment === "Karyawan" && r.tenant);
    const m = groupBy(list, (r) => r.tenant as string);
    const out = Array.from(m.entries()).map(([tenant, rows]) => {
      const avg = rows.reduce((a, b) => a + b.score, 0) / rows.length;
      return { tenant, avg: +avg.toFixed(2), n: rows.length };
    });
    out.sort((a, b) => b.avg - a.avg);
    return out.slice(0, 10);
  }, [filteredRows]);

  const totalResponses = filteredRows.length;
  const overallAvg = useMemo(() => {
    if (!totalResponses) return 0;
    const sum = filteredRows.reduce((a, b) => a + b.score, 0);
    return +(sum / totalResponses).toFixed(2);
  }, [filteredRows, totalResponses]);

  const allTenants = useMemo(() => {
    const s = new Set<string>();
    for (const r of rows) if (r.segment === "Karyawan" && r.tenant) s.add(r.tenant);
    return ["Semua Tenant", ...Array.from(s).sort()];
  }, [rows]);

  // Data untuk grafik rata-rata per segmen
  const chartAvgBySeg = bySegment.map((x) => ({ segment: x.segment, avg: x.avg, n: x.count }));

  // Data untuk stacked bar distribusi 1..5 per segmen
  const chartDistBySeg = bySegment.map((x) => ({
    segment: x.segment,
    "⭐1": x.dist[1],
    "⭐2": x.dist[2],
    "⭐3": x.dist[3],
    "⭐4": x.dist[4],
    "⭐5": x.dist[5],
  }));

  return (
    <div className="min-h-screen bg-gray-50 text-gray-900">
      <header className="px-6 py-5 bg-white shadow-sm sticky top-0 z-10">
        <div className="max-w-7xl mx-auto flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight">Dashboard Kepuasan Tenant</h1>
          <div className="flex items-center gap-3">
            <select aria-label="Mode data" className="px-3 py-2 rounded-xl border bg-white" value={mode} onChange={(e) => setMode(e.target.value as any)}>
              <option value="live">Live (Typeform)</option>
              <option value="mock">Demo (Mock)</option>
            </select>
            <div className="flex items-center gap-2">
              <label className="text-sm">Dari</label>
              <input type="date" className="px-3 py-2 rounded-xl border bg-white" value={parseDateOnly(from)} onChange={(e) => setFrom(new Date(e.target.value))} />
            </div>
            <div className="flex items-center gap-2">
              <label className="text-sm">Sampai</label>
              <input type="date" className="px-3 py-2 rounded-xl border bg-white" value={parseDateOnly(to)} onChange={(e) => setTo(new Date(e.target.value))} />
            </div>
            <select aria-label="Filter tenant" className="px-3 py-2 rounded-xl border bg-white" value={tenantFilter} onChange={(e) => setTenantFilter(e.target.value)}>
              {allTenants.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto p-6">
        {/* STATUS BAR */}
        <section className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
          <KpiCard title="Rata-rata Total" value={overallAvg.toFixed(2)} subtitle="Skala 1–5" />
          <KpiCard title="Jumlah Respon" value={totalResponses} subtitle={`${parseDateOnly(from)} → ${parseDateOnly(to)}`} />
          <KpiCard title="Tenant Teratas" value={tenantStats[0]?.tenant || "-"} subtitle={`Avg ${tenantStats[0]?.avg ?? "-"}`} />
          <KpiCard title="Mode" value={mode === "live" ? "Live" : "Demo"} subtitle="Sumber data" />
        </section>

        {/* PROGRESS TARGET per SEGMENT */}
        <section className="bg-white rounded-2xl shadow p-4 mb-6">
          <h2 className="text-lg font-semibold mb-4">Cakupan Respon vs Target per Segmen</h2>
          <div className="space-y-4">
            {bySegment.map((s) => (
              <div key={s.segment} className="">
                <div className="flex items-center justify-between mb-1">
                  <span className="font-medium">{s.segment}</span>
                  <span className="text-sm text-gray-600">
                    {s.count} / {TARGETS[s.segment] ?? "-"} respon
                  </span>
                </div>
                <div
                  className="w-full h-3 bg-gray-200 rounded-full overflow-hidden"
                  role="progressbar"
                  aria-valuenow={Math.min(100, Math.round(((s.count || 0) / (TARGETS[s.segment] || s.count || 1)) * 100))}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div className="h-full bg-green-500" style={{ width: `${Math.min(100, ((s.count || 0) / (TARGETS[s.segment] || s.count || 1)) * 100)}%` }} />
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* AVG BY SEGMENT */}
        <section className="bg-white rounded-2xl shadow p-4 mb-6">
          <h2 className="text-lg font-semibold mb-4">Rata-rata Kepuasan per Segmen</h2>
          <div className="w-full h-80">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartAvgBySeg} margin={{ top: 10, right: 10, bottom: 0, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="segment" tick={{ fontSize: 12 }} />
                <YAxis domain={[0, 5]} tick={{ fontSize: 12 }} />
                <Tooltip />
                <Legend />
                <Bar dataKey="avg" name="Rata-rata" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>

        {/* DIST BY SEGMENT */}
        <section className="bg-white rounded-2xl shadow p-4 mb-6">
          <h2 className="text-lg font-semibold mb-4">Distribusi Skor (1–5) per Segmen</h2>
          <div className="w-full h-96">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartDistBySeg} stackOffset="none" margin={{ top: 10, right: 10, bottom: 0, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="segment" tick={{ fontSize: 12 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
                <Tooltip />
                <Legend />
                <Bar dataKey="⭐1" stackId="a" name="Skor 1" />
                <Bar dataKey="⭐2" stackId="a" name="Skor 2" />
                <Bar dataKey="⭐3" stackId="a" name="Skor 3" />
                <Bar dataKey="⭐4" stackId="a" name="Skor 4" />
                <Bar dataKey="⭐5" stackId="a" name="Skor 5" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>

        {/* TREN WAKTU */}
        <section className="bg-white rounded-2xl shadow p-4 mb-6">
          <h2 className="text-lg font-semibold mb-4">Tren Rata-rata Harian</h2>
          <div className="w-full h-80">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={byDay} margin={{ top: 10, right: 10, bottom: 0, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="day" tick={{ fontSize: 12 }} />
                <YAxis domain={[0, 5]} tick={{ fontSize: 12 }} />
                <Tooltip />
                <Legend />
                <Line type="monotone" dataKey="avg" name="Rata-rata" />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </section>

        {/* TENANT TERATAS (KHUSUS KARYAWAN) */}
        <section className="bg-white rounded-2xl shadow p-4 mb-10">
          <h2 className="text-lg font-semibold mb-4">Tenant Teratas (Segmen Karyawan)</h2>
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="bg-gray-100">
                  <th className="px-4 py-2 text-left">#</th>
                  <th className="px-4 py-2 text-left">Tenant</th>
                  <th className="px-4 py-2 text-left">Rata-rata</th>
                  <th className="px-4 py-2 text-left">N</th>
                </tr>
              </thead>
              <tbody>
                {tenantStats.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-4 py-6 text-center text-gray-500">
                      Belum ada data (atau filter tenant menyembunyikan semua baris)
                    </td>
                  </tr>
                )}
                {tenantStats.map((t, i) => (
                  <tr key={t.tenant} className="border-b last:border-b-0">
                    <td className="px-4 py-2">{i + 1}</td>
                    <td className="px-4 py-2">{t.tenant}</td>
                    <td className="px-4 py-2">{t.avg.toFixed(2)}</td>
                    <td className="px-4 py-2">{t.n}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {error && (
          <div className="bg-red-50 text-red-700 p-4 rounded-xl">
            <p className="font-medium">Gagal memuat: {error}</p>
            <p className="text-sm">Periksa koneksi atau konfigurasi API.</p>
          </div>
        )}

        {loading && <div className="mt-4 text-sm text-gray-500">Memuat data…</div>}
      </main>

      <footer className="max-w-7xl mx-auto p-6 text-xs text-gray-500">
        <p>
          <strong>Catatan integrasi:</strong> untuk mode Live, sediakan API route yang memanggil Typeform (contoh di bawah) agar token tidak diekspos ke browser.
        </p>
      </footer>

      {/**
       * ======================
       *  CUPlIKAN API ROUTE
       * ======================
       * Simpan ini sebagai /pages/api/typeform.js (Next.js)
       * Pastikan Anda set ENV: TYPEFORM_TOKEN dan FORM_ID (atau beberapa FORM_ID jika perlu)
       * Opsi: gunakan hidden field "segment" & "tenant" saat menyebarkan link Typeform.
       *
       * import fetch from 'node-fetch'; (untuk Node < 18)
       *
       * export default async function handler(req, res) {
       *   try {
       *     const { from, to } = req.query; // format YYYY-MM-DD
       *     const FORM_ID = process.env.FORM_ID; // ganti sesuai kebutuhan
       *     const token = process.env.TYPEFORM_TOKEN;
       *     if (!token || !FORM_ID) {
       *       return res.status(500).json({ error: 'Missing TYPEFORM_TOKEN or FORM_ID' });
       *     }
       *
       *     // Pagination sederhana; sesuaikan jika respons besar
       *     const params = new URLSearchParams();
       *     if (from) params.append('since', new Date(`${from}T00:00:00Z`).toISOString());
       *     if (to) params.append('until', new Date(`${to}T23:59:59Z`).toISOString());
       *     params.append('page_size', '1000');
       *
       *     let url = `https://api.typeform.com/forms/${FORM_ID}/responses?${params.toString()}`;
       *     const headers = { Authorization: `Bearer ${token}` };
       *     let all = [];
       *     // Catatan: API Typeform memiliki mekanisme pagination (page, token) —
       *     // untuk implementasi penuh, lakukan loop berdasarkan page.has_more & page.token
       *     const r = await fetch(url, { headers });
       *     if (!r.ok) {
       *       const txt = await r.text();
       *       return res.status(r.status).json({ error: txt });
       *     }
       *     const j = await r.json();
       *     all = j.items || [];
       *
       *     res.status(200).json({ items: all });
       *   } catch (e) {
       *     res.status(500).json({ error: e?.message || 'Unknown error' });
       *   }
       * }
       */}
    </div>
  );
}

function KpiCard({ title, value, subtitle }: { title: string; value: React.ReactNode; subtitle?: string }) {
  return (
    <div className="bg-white rounded-2xl shadow p-4">
      <div className="text-xs uppercase tracking-wide text-gray-500">{title}</div>
      <div className="text-2xl font-bold">{value}</div>
      {subtitle && <div className="text-xs text-gray-500">{subtitle}</div>}
    </div>
  );
}
