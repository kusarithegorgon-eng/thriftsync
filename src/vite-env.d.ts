/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL: string;
  readonly VITE_SUPABASE_ANON_KEY: string;
  readonly VITE_EMAILJS_SERVICE_ID?: string;
  readonly VITE_EMAILJS_CONTACT_TEMPLATE_ID?: string;
  readonly VITE_EMAILJS_PUBLIC_KEY?: string;
  readonly VITE_PAYMONGO_PUBLIC_KEY?: string;
  readonly VITE_GCASH_SIMULATION_ENABLED?: string;
  readonly VITE_ENABLE_DEMO_BYPASS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
