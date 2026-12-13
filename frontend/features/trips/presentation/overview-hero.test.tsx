import type { ImgHTMLAttributes } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

type MockNextImageProps = ImgHTMLAttributes<HTMLImageElement> & {
  fill?: boolean;
  unoptimized?: boolean;
  priority?: boolean;
};

vi.mock("next/image", () => ({
  default: (props: MockNextImageProps) => {
    const imgProps = { ...props };
    delete imgProps.fill;
    delete imgProps.unoptimized;
    delete imgProps.priority;

    // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
    return <img {...imgProps} />;
  },
}));

import { OverviewHero } from "./overview-hero";

describe("OverviewHero", () => {
  it("detaches the cover and parallax during active trips", () => {
    const { container, rerender } = render(null);
    container.style.overflowY = "auto";
    const add = vi.spyOn(container, "addEventListener");
    const remove = vi.spyOn(container, "removeEventListener");
    const props = { tripName: "Coast", destination: "Hoi An", coverImageUrl: null };
    rerender(<OverviewHero {...props} status="CANCELLED" />);
    const listener = add.mock.calls.find(([event]) => event === "scroll")?.[1];
    expect(listener).toBeDefined();

    rerender(<OverviewHero {...props} status="ONGOING" />);
    expect(remove).toHaveBeenCalledWith("scroll", listener);
    expect(add.mock.calls.filter(([event]) => event === "scroll")).toHaveLength(1);
    expect(container.querySelector(".animate-scroll-cue")).toBeNull();
    expect(screen.getByText("Ongoing")).toBeVisible();
    expect(screen.getByRole("heading", { level: 1, name: "Coast" })).toBeVisible();

    rerender(<OverviewHero {...props} status="PLANNING" />);
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText("Planning")).toBeInTheDocument();
    expect(container.querySelector(".animate-scroll-cue")).toBeNull();
    rerender(<OverviewHero {...props} status="COMPLETED" />);
    expect(container.querySelector(".animate-scroll-cue")).toBeInTheDocument();
  });

  it("renders trip name, destination, and status badge", () => {
    render(
      <OverviewHero
        tripName="Da Lat Weekend Escape"
        destination="Da Lat, Vietnam"
        coverImageUrl="https://example.com/cover.jpg"
        status="COMPLETED"
      />,
    );
    expect(
      screen.getByRole("heading", { name: "Da Lat Weekend Escape" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Da Lat, Vietnam")).toBeInTheDocument();
    expect(screen.getByText(/Completed/i)).toBeInTheDocument();
  });

  it("marks decorative layers as aria-hidden", () => {
    const { container } = render(
      <OverviewHero
        tripName="Trip"
        destination="Somewhere"
        coverImageUrl={null}
        status="COMPLETED"
      />,
    );
    const decoratives = container.querySelectorAll('[aria-hidden="true"]');
    expect(decoratives.length).toBeGreaterThanOrEqual(4);
  });

  it("uses cover image as alt source", () => {
    const { container } = render(
      <OverviewHero
        tripName="My Trip"
        destination="Here"
        coverImageUrl="/some.jpg"
        status="CANCELLED"
      />,
    );
    const img = container.querySelector("img");
    expect(img?.getAttribute("alt")).toBe("My Trip cover");
  });
});
