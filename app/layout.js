export const metadata = {
  title: 'تبسيرة',
  description: 'تبسيرة، لعبة ورق عائلية أونلاين.',
};

export default function RootLayout({ children }) {
  return (
    <html lang="ar" dir="rtl">
      <body>{children}</body>
    </html>
  );
}
