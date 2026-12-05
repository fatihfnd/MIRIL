/** @type {import('next').NextConfig} */
// GitHub Pages alt yolu. Yerelde kök dizinde çalıştırmak için: NEXT_PUBLIC_BASE_PATH= npm run dev
const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? '/MIRIL';

const nextConfig = {
  output: 'export',
  basePath,
  env: { NEXT_PUBLIC_BASE_PATH: basePath },
  images: { unoptimized: true },
};

export default nextConfig;
