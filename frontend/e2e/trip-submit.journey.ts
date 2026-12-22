import { expect, test, type Locator } from "@playwright/test";

const NAME = "Lantern weekend";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

test("creating waits for pending choices and a lost response still leaves one trip", async ({ page }, info) => {
  const phone = info.project.use.hasTouch;
  const activate = (target: Locator) => phone ? target.tap() : target.click();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await page.setExtraHTTPHeaders({ "X-Real-IP": phone ? "198.51.100.2" : "198.51.100.1" });
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`planner-${info.project.name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await activate(button("Sign in"));
  await activate(page.getByRole("link", { name: "+ New trip" }));

  // Django commits the first create, but the browser never receives its response.
  const created: { requestId: string; tripId: string; destinationId: string; cover: string }[] = [];
  await page.route("**/api/trips", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON();
    const response = await route.fetch();
    created.push({
      requestId: body.request_id,
      tripId: (await response.json()).trip.id,
      destinationId: body.destination_provider_id,
      cover: body.cover_image_url,
    });
    return created.length === 1 ? route.abort() : route.fulfill({ response });
  });

  const name = page.getByLabel("Trip name");
  await name.fill(NAME);
  for (const picker of ["Pick start date", "Pick end date"]) {
    await activate(button(picker));
    await page.getByRole("button", { name: /next month/i }).click();
    await page.getByRole("gridcell").filter({ hasText: /^15$/ }).getByRole("button").click();
    await expect(page.getByRole("grid")).toHaveCount(0);
  }

  // Location search is off in this stack, so its two answers are supplied here.
  const lookup = Promise.withResolvers<void>();
  await page.route("**/api/location-search/suggest?*", (route) => route.fulfill({ json: { suggestions: [
    { provider: "here", provider_id: "here:hoi-an", title: "Hoi An", subtitle: "Quang Nam" },
  ] } }));
  await page.route("**/api/location-search/lookup?*", async (route) => {
    await lookup.promise;
    await route.fulfill({ json: {
      destination: "Hoi An, Quang Nam", destination_provider: "here", destination_provider_id: "here:hoi-an",
      destination_lat: 15.88, destination_lng: 108.33, destination_country_code: "VN",
    } });
  });
  await page.getByLabel("Destination").fill("Hoi");
  await activate(page.getByRole("option", { name: /Hoi An/ }));
  await expect(button("Checking destination…")).toBeDisabled();
  await name.press("Enter");
  lookup.resolve();
  await expect(button("Create trip")).toBeEnabled();

  const upload = Promise.withResolvers<void>();
  await page.route("**/api/trips/cover-upload", async (route) => {
    await upload.promise;
    await route.continue();
  }, { times: 1 });
  const photo = page.locator('input[type="file"]');
  await photo.setInputFiles({ name: "lanterns.png", mimeType: "image/png", buffer: PNG });
  await expect(button("Waiting for cover…")).toBeDisabled();
  await name.press("Enter");
  await expect(button("Cancel upload")).toBeVisible();
  expect(created).toHaveLength(0);
  upload.resolve();
  const preview = page.getByAltText("Trip cover preview");
  await expect(preview).toHaveAttribute("src", /\/media\/trip-covers\//);

  await activate(button("Create trip"));
  await expect(page.getByText("Failed to create trip.")).toBeVisible();

  // Giving up on another cover changes nothing, so the retry is the same request.
  const cover = await preview.getAttribute("src");
  await page.route("**/api/trips/cover-upload", () => {});
  await photo.setInputFiles({ name: "beach.png", mimeType: "image/png", buffer: PNG });
  await expect(button("Waiting for cover…")).toBeDisabled();
  await button("Cancel upload").press("Enter");
  await expect(button("Change cover image")).toBeFocused();
  await expect(preview).toHaveAttribute("src", cover!);
  await name.press("Enter");

  await expect(page.getByRole("heading", { name: NAME, exact: true, level: 1 })).toBeVisible();
  expect(created).toHaveLength(2);
  expect(created[1]).toEqual(created[0]);
  expect(created[0]).toMatchObject({ destinationId: "here:hoi-an", cover: expect.stringContaining("/media/trip-covers/") });
  await page.goto("/");
  await expect(page.getByRole("main").getByRole("heading", { name: NAME, exact: true })).toHaveCount(1);
});
