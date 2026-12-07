# Flat Scout

A mobile-first app for comparing a flat’s driving commutes to your frequent places.

## Run locally

Install Node.js 22 or newer. From the `flat-scout` directory, copy `.env.example` to `.env` and fill in these values:

```dotenv
MAPS_API_KEY=your-server-side-google-maps-key
INVITE_CODES=first-random-invite-code,second-random-invite-code
```

Use long, random invite codes and share them privately. The server trims spaces around each code, and codes are case-sensitive. The `.env` file is ignored by Git. Each invite can unlock one browser. The server records redeemed codes as SHA-256 hashes in `redeemed-invites.txt`.

```sh
node --env-file=.env server.mjs
```

Open http://127.0.0.1:8765 or http://localhost:8765. If you set `APP_ORIGIN`, use that exact address. Enter a fresh invite code. The signed, HttpOnly cookie lasts up to a year and renews on visits. Clearing cookies, switching browsers or site addresses, or changing the Maps API key requires a fresh code. You can rotate `INVITE_CODES` independently of current browser sessions.

For phone access, run the Node server behind HTTPS and set `APP_ORIGIN` to the exact HTTPS address, including the port if applicable. Terminate TLS at the reverse proxy and point it at the Node server. Keep the Node port private. Serve every app path through the Node server so access checks apply to pages and API calls.

## Deploy with Docker Compose

1. Copy the project to your server. Create a local `.env` from `.env.example` and set `MAPS_API_KEY`, `INVITE_CODES`, and `APP_ORIGIN=https://flat-scout.example.com` using your real HTTPS address.
2. Create the host file once in the `flat-scout` directory. The container runs as UID 1000 and needs read and write access to it:

   ```sh
   touch redeemed-invites.txt
   sudo chown 1000:1000 redeemed-invites.txt
   sudo chmod 600 redeemed-invites.txt
   ```

3. Start the service:

   ```sh
   docker compose config --quiet
   docker compose up -d --build
   docker compose ps
   ```

4. Configure the HTTPS reverse proxy on the host to forward every path to `http://127.0.0.1:8765` and preserve the original `Host` header. Open your public HTTPS address and enter a fresh invite code.

Compose publishes the port on the host’s loopback interface. The API key and invite codes enter the container at runtime. The host’s `redeemed-invites.txt` file is bind-mounted into the container, so records survive rebuilds and restarts. Keep that file when deploying updates and run a single app container against it. Codes redeemed before this feature was installed have no recorded history, so replace previously shared codes with fresh ones when you deploy. If you have already signed in, visit the upgraded app once before rotating the codes to refresh your existing cookie.

Flats and places are stored in the browser. Export a backup before switching from your local URL to the server domain, then import it at the new address.

### Verify invite persistence

After updating the deployment, run `docker compose up -d --build --force-recreate`. Open the same public HTTPS address in your regular browser. If the invite screen appears and you previously unlocked this browser, tap **Continue with your saved session** once to refresh the existing cookie. A browser that clears cookies on exit requires a fresh code.

Only a successful redemption in a browser without a session adds a line. To verify the mounted file, record these counts before and after redeeming a fresh code:

```sh
sudo wc -l redeemed-invites.txt
docker compose exec -T flat-scout wc -l /app/redeemed-invites.txt
```

Both counts should increase by one. If they differ, check which host file is mounted:

```sh
docker inspect "$(docker compose ps -q flat-scout)" --format '{{range .Mounts}}{{println .Source "->" .Destination}}{{end}}'
```

### Phone location

Open the public HTTPS URL directly in your phone’s browser, turn on location services, and allow location access for the site when prompted. If Nginx sets a `Permissions-Policy` header, leave out its `geolocation` directive or set it to `geolocation=(self)`. The upstream proxy connection to `127.0.0.1` can use HTTP.

## Connect Google Maps

1. In a billing-enabled Google Cloud project, enable Routes API.
2. Enable Maps Experience agent tools API for Maps links whose destination cannot be read directly from the URL or its redirect.
3. Restrict the server API key to those services and, if the server has a fixed public egress IP, to that IP. Put the key in `MAPS_API_KEY` on the server and restart. A website-restricted browser key from a previous version may need to be replaced with a server key.

[Google Routes API setup](https://developers.google.com/maps/documentation/routes/cloud-setup) · [Google Maps Tools Resolution API](https://developers.google.com/maps/ai/maps-experience-agent-tools/resolution-api)

To add a frequent place, copy a Google Maps link to that place and paste it into **Add place**. Google estimates the driving time and distance for departure now. If you enter a usual travel time, it appears separately alongside the estimate. Recalculating a saved flat uses your current frequent places. If your frequent-place list is empty, the app uses the flat’s saved copy.

**Flat location** accepts a Google Maps link, an address, or latitude and longitude. If every route reports an unrecognized location, try dropping a pin at the flat in Google Maps and pasting its share link, or use **Use my current location** when you’re at the flat.

If a commute is missing, check the message next to that place and run `docker compose logs --tail=50 flat-scout`. A Routes request can succeed while individual destinations return errors. The log reports the result count, destination numbers within each request, and any Google status codes, without listing addresses or API keys. If Google supplies a drive time without current traffic, the app labels it on that result.

## Data and backups

Flat names, entered locations, GPS coordinates collected at your request, and manually entered times are stored by browser and site address without an app-imposed expiration. The browser can clear or evict local storage. Use **Backups → Download backup** to keep a separate copy, and **Import backup** to restore it. Backup files contain your saved locations in plain text. The server sends location inputs to Google for route calculations. For short Maps links, it reads Google's redirect first and uses Google's link-resolution API if the redirect does not identify the destination.

Google’s standard Routes API terms restrict caching calculated travel times and distances. Reopen a flat and calculate again to get fresh estimates. [Google Routes API storage policy](https://developers.google.com/maps/documentation/routes/policies#data-storage-caching-and-scraping)
