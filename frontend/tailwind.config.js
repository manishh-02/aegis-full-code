/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        base: {
          950: '#05070a',
          900: '#0a0e14',
          850: '#0d1219',
          800: '#111722',
          700: '#1a212e',
          600: '#252d3d',
          500: '#3a4456',
        },
        accent: {
          DEFAULT: '#3b82f6',
          dim: '#1d4ed8',
          glow: '#60a5fa',
        },
        violet: {
          glow: '#a78bfa',
        },
        severity: {
          critical: '#ef4444',
          high: '#f97316',
          medium: '#eab308',
          low: '#3b82f6',
          info: '#64748b',
        },
        success: '#22c55e',
        warn: '#eab308',
        danger: '#ef4444',
      },
      fontFamily: {
        mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
        sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        display: ['"Space Grotesk"', 'Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
      },
      backgroundImage: {
        'aegis-radial':
          'radial-gradient(circle at 20% 0%, rgba(59,130,246,0.16), transparent 45%), radial-gradient(circle at 85% 15%, rgba(167,139,250,0.12), transparent 40%)',
        'aegis-mesh':
          'linear-gradient(rgba(59,130,246,0.5) 1px, transparent 1px), linear-gradient(90deg, rgba(59,130,246,0.5) 1px, transparent 1px)',
        'shimmer-gradient':
          'linear-gradient(110deg, transparent 30%, rgba(255,255,255,0.55) 50%, transparent 70%)',
        'sheen-gold':
          'linear-gradient(110deg, #93c5fd 10%, #f0f9ff 30%, #a78bfa 45%, #93c5fd 60%, #f0f9ff 75%, #a78bfa 90%)',
      },
      boxShadow: {
        glow: '0 0 0 1px rgba(59,130,246,0.25), 0 8px 30px -8px rgba(59,130,246,0.45)',
        'glow-violet': '0 0 0 1px rgba(167,139,250,0.25), 0 8px 30px -8px rgba(167,139,250,0.4)',
        card: '0 1px 0 0 rgba(255,255,255,0.03) inset, 0 12px 32px -16px rgba(0,0,0,0.6)',
      },
      animation: {
        'pulse-slow': 'pulse 3s cubic-bezier(0.4, 0, 0.6, 1) infinite',
        'scan-line': 'scanline 2s linear infinite',
        float: 'float 6s ease-in-out infinite',
        'float-delayed': 'float 7s ease-in-out infinite 1.5s',
        shimmer: 'shimmer 2.6s linear infinite',
        'gradient-x': 'gradient-x 6s ease infinite',
        'fade-in-up': 'fade-in-up 0.6s cubic-bezier(0.16, 1, 0.3, 1) both',
        'fade-in': 'fade-in 0.5s ease both',
        'scale-in': 'scale-in 0.35s cubic-bezier(0.16, 1, 0.3, 1) both',
        'spin-slow': 'spin 8s linear infinite',
        'name-glow': 'name-glow 3.5s ease-in-out infinite',
        'border-flow': 'border-flow 4s linear infinite',
      },
      keyframes: {
        scanline: {
          '0%': { transform: 'translateY(-100%)' },
          '100%': { transform: 'translateY(100%)' },
        },
        float: {
          '0%, 100%': { transform: 'translateY(0px)' },
          '50%': { transform: 'translateY(-14px)' },
        },
        shimmer: {
          '0%': { backgroundPosition: '-200% 0' },
          '100%': { backgroundPosition: '200% 0' },
        },
        'gradient-x': {
          '0%, 100%': { backgroundPosition: '0% 50%' },
          '50%': { backgroundPosition: '100% 50%' },
        },
        'fade-in-up': {
          '0%': { opacity: '0', transform: 'translateY(16px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        'fade-in': {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        'scale-in': {
          '0%': { opacity: '0', transform: 'scale(0.94)' },
          '100%': { opacity: '1', transform: 'scale(1)' },
        },
        'name-glow': {
          '0%, 100%': { filter: 'drop-shadow(0 0 6px rgba(96,165,250,0.55)) drop-shadow(0 0 14px rgba(167,139,250,0.25))' },
          '50%': { filter: 'drop-shadow(0 0 14px rgba(167,139,250,0.75)) drop-shadow(0 0 26px rgba(96,165,250,0.4))' },
        },
        'border-flow': {
          '0%': { backgroundPosition: '0% 50%' },
          '100%': { backgroundPosition: '200% 50%' },
        },
      },
    },
  },
  plugins: [],
}
