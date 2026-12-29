import { unstable_cache } from "next/cache"

import { readCirculatingSupply } from "@/services/circulatingSupply"

// Recomputed at most every 10 minutes. When a refresh fails, Next.js keeps serving the last good value.
const getCirculatingSupply = unstable_cache(readCirculatingSupply, ["scr-circulating-supply"], { revalidate: 600 })

const headers = {
  "Content-Type": "text/plain; charset=utf-8",
  // the static file this replaces was readable cross-origin, and other sites fetch it from the browser
  "Access-Control-Allow-Origin": "*",
}

export async function GET() {
  try {
    const supply = await getCirculatingSupply()
    return new Response(supply, { headers: { ...headers, "Cache-Control": "public, max-age=0, must-revalidate" } })
  } catch (error) {
    // only without any cached value: an error status is safer than a wrong number
    console.error(error instanceof Error ? error.message : "SCR supply: unknown error")
    return new Response("Circulating supply is temporarily unavailable", { status: 503, headers: { ...headers, "Cache-Control": "no-store" } })
  }
}
