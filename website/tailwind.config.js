/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,jsx}"],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        // Calm, grounded matte blue accent (no neon indigo/cyan gradients).
        accent: {
          DEFAULT: "#5a86d6",
          50: "#eff4fc",
          100: "#dce6f8",
          200: "#bdd1f2",
          300: "#94b4e9",
          400: "#7298de",
          500: "#5a86d6",
          600: "#476fc0",
          700: "#3a5a9e",
          800: "#324c82",
          900: "#2c4069"
        },
        "accent-2": "#7aa2e3",
        ink: {
          bg: "#111214",
          surface: "#17191d",
          surface2: "#1f2228"
        }
      },
      fontFamily: {
        sans: ['Inter', '-apple-system', 'BlinkMacSystemFont', '"Segoe UI"', 'Roboto', 'Helvetica', 'Arial', 'sans-serif'],
        serif: ['"Iowan Old Style"', '"Palatino Linotype"', 'Palatino', 'Georgia', 'serif']
      },
      boxShadow: {
        card: "0 1px 2px rgba(0,0,0,0.28), 0 0 0 1px rgba(255,255,255,0.02) inset",
        elevated: "0 12px 32px -12px rgba(0,0,0,0.55)",
        glow: "0 1px 2px rgba(0,0,0,0.35)",
        "glow-sky": "0 1px 2px rgba(0,0,0,0.35)"
      }
    }
  },
  plugins: []
};
