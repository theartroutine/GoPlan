import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { TripViewport } from "./trip-viewport";

afterEach(() => history.replaceState(null, "", "/"));

function page(path: string, identity = "one") {
  return (
    <TripViewport key={identity} path={path}>
      <div>{path}</div>
    </TripViewport>
  );
}

it("keeps independent scroll positions and focuses the new destination", () => {
  const { rerender } = render(page("overview"));
  const main = screen.getByRole("main");
  fireEvent.scroll(main, { target: { scrollTop: 240 } });
  rerender(page("members"));
  expect(main).toHaveFocus();
  expect(main.scrollTop).toBe(0);
  fireEvent.scroll(main, { target: { scrollTop: 70 } });
  rerender(page("overview"));
  expect(main.scrollTop).toBe(240);
  rerender(page("members"));
  expect(main.scrollTop).toBe(70);
  rerender(page("overview", "second-trip"));
  expect(screen.getByRole("main").scrollTop).toBe(0);
});

it.each(["?activity=meeting", "#proposals"])("lets an explicit target %s take precedence", (target) => {
  const { rerender } = render(page("timeline"));
  const main = screen.getByRole("main");
  fireEvent.scroll(main, { target: { scrollTop: 90 } });
  rerender(page("chat"));
  history.replaceState(null, "", "/timeline" + target);
  rerender(page("timeline"));
  expect(main.scrollTop).toBe(0);
});

it("restores the exact Today activity after consulting Timeline, including the expanded view", () => {
  const overview = "/trips/one/overview";
  const url = overview + "?today=1";
  const timeline = "/trips/one/timeline";
  function today() {
    return (
      <TripViewport key="one" path={overview}>
        <div>
          <a id="today-stop-a" href={timeline + "?activity=a"} onClick={(event) => event.preventDefault()}>Train</a>
        </div>
      </TripViewport>
    );
  }
  history.replaceState(null, "", url);
  const { rerender } = render(today());
  const main = screen.getByRole("main");
  fireEvent.scroll(main, { target: { scrollTop: 610 } });
  fireEvent.click(screen.getByRole("link", { name: "Train" }));
  history.replaceState(null, "", timeline + "?activity=a");
  rerender(page(timeline));
  expect(main.scrollTop).toBe(0);
  history.replaceState(null, "", url);
  rerender(today());
  expect(main.scrollTop).toBe(610);
  expect(screen.getByRole("link", { name: "Train" })).toHaveFocus();
});
