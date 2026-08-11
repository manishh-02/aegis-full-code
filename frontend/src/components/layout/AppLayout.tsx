import { Outlet } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';
import { Footer } from './Footer';

export function AppLayout() {
  return (
    <div id="app-shell" className="flex h-screen bg-base-950 text-slate-200">
      <Sidebar />
      <div id="app-main-column" className="flex-1 flex flex-col min-w-0">
        <Topbar />
        <main id="app-main-content" className="flex-1 overflow-y-auto px-6 py-6">
          <Outlet />
        </main>
        <Footer />
      </div>
    </div>
  );
}
