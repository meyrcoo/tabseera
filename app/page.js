'use client';

import { useEffect } from 'react';

export default function Home() {
  useEffect(() => {
    window.location.replace(`/index.html${window.location.search}${window.location.hash}`);
  }, []);

  return <main style={{ minHeight: '100vh', background: '#231417', color: '#f3e7d6', display: 'grid', placeItems: 'center', fontFamily: 'sans-serif' }}>جاري فتح تبسيرة…</main>;
}
