import '../styles/globals.css';
import { AppProviders } from '../contexts/AppProviders';
import { ShellGate } from './ShellGate';

export const metadata = {
  title: 'Multi-Organization ERP & Business Management Platform',
  description: 'Professional Multi-Organization, Multi-Industry ERP & Business Management Platform'
};

export default function RootLayout({ children }) {
  return (
    <html lang="en" data-theme="ocean-blue">
      <body>
        <AppProviders>
          <ShellGate>{children}</ShellGate>
        </AppProviders>
      </body>
    </html>
  );
}
