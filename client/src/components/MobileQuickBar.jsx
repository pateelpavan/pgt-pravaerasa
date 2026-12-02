import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { Home, Phone, MessageCircle, Mail, LayoutDashboard, LogIn } from 'lucide-react';

export default function MobileQuickBar() {
  const { isAuthenticated, isAdmin } = useAuth();
  const location = useLocation();

  const portalPath = isAuthenticated ? (isAdmin ? '/admin' : '/dashboard') : '/login';
  const portalLabel = isAuthenticated ? 'Portal' : 'Login';

  return (
    <nav
      aria-label="Mobile quick connectivity bar"
      className="fixed bottom-0 inset-x-0 z-40 lg:hidden bg-white/95 backdrop-blur-md border-t border-slate-200 shadow-[0_-6px_20px_-6px_rgba(15,23,42,0.12)] px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
    >
      <div className="grid grid-cols-5 gap-1 max-w-md mx-auto items-center">
        <Link
          to="/"
          className={`flex flex-col items-center justify-center py-1.5 rounded-full text-[10px] font-bold transition-all active:scale-95 ${
            location.pathname === '/'
              ? 'text-orange-600 bg-orange-50'
              : 'text-slate-600 hover:text-orange-600'
          }`}
        >
          <Home className="w-4 h-4 mb-0.5" />
          <span>Home</span>
        </Link>

        <a
          href="tel:+917416472177"
          className="flex flex-col items-center justify-center py-1.5 rounded-full text-[10px] font-bold text-slate-600 hover:text-orange-600 transition-all active:scale-95"
        >
          <Phone className="w-4 h-4 mb-0.5 text-orange-600" />
          <span>Call</span>
        </a>

        <a
          href="https://wa.me/917416472177?text=Hello%20PTG%20Team%2C%20I%20would%20like%20to%20connect%20regarding%20a%20project."
          target="_blank"
          rel="noreferrer"
          className="flex flex-col items-center justify-center py-1.5 rounded-full text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200/80 transition-all active:scale-95"
        >
          <MessageCircle className="w-4 h-4 mb-0.5 text-emerald-600" />
          <span>WhatsApp</span>
        </a>

        <a
          href="mailto:pgtpaverasa3@gmail.com"
          className="flex flex-col items-center justify-center py-1.5 rounded-full text-[10px] font-bold text-slate-600 hover:text-orange-600 transition-all active:scale-95"
        >
          <Mail className="w-4 h-4 mb-0.5 text-amber-600" />
          <span>Email</span>
        </a>

        <Link
          to={portalPath}
          className={`flex flex-col items-center justify-center py-1.5 rounded-full text-[10px] font-bold transition-all active:scale-95 ${
            location.pathname === '/login' || location.pathname === '/dashboard' || location.pathname === '/admin'
              ? 'bg-gradient-to-r from-orange-500 to-amber-500 text-white shadow-sm'
              : 'text-orange-700 bg-orange-50 border border-orange-200/80'
          }`}
        >
          {isAuthenticated ? (
            <LayoutDashboard className="w-4 h-4 mb-0.5" />
          ) : (
            <LogIn className="w-4 h-4 mb-0.5" />
          )}
          <span>{portalLabel}</span>
        </Link>
      </div>
    </nav>
  );
}
