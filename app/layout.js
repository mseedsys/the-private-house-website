export const metadata = {
  title: 'The Private House Resort',
  description: 'Private beachfront resort in Calatagan, Batangas.'
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
