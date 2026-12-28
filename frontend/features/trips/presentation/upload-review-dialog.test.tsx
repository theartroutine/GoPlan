import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UploadReviewDialog } from "@/features/trips/presentation/upload-review-dialog";

function makeFile(name: string, sizeBytes = 1024, type = "image/jpeg") {
  const blob = new Blob(["x".repeat(sizeBytes)], { type });
  return new File([blob], name, { type, lastModified: 1700000000000 });
}

describe("UploadReviewDialog", () => {
  beforeEach(() => {
    let objectUrlIndex = 0;
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn(() => {
        objectUrlIndex += 1;
        return `blob:staged-${objectUrlIndex}`;
      }),
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: vi.fn(),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders count, total size, and a tile per staged file", () => {
    const files = [makeFile("a.jpg", 1024), makeFile("b.jpg", 2048)];
    render(
      <UploadReviewDialog
        open
        files={files}
        uploading={false}
        optimizing={false}
        error={null}
        onAddFiles={vi.fn()}
        onRemoveFile={vi.fn()}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "Review photos" });
    expect(within(dialog).getByText(/2 photos · 3\.0 KB/)).toBeInTheDocument();
    expect(within(dialog).getByAltText("a.jpg")).toBeInTheDocument();
    expect(within(dialog).getByAltText("b.jpg")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Upload 2 photos" })).toBeEnabled();
  });

  it("calls onRemoveFile with the tile index", () => {
    const onRemoveFile = vi.fn();
    const files = [makeFile("a.jpg"), makeFile("b.jpg")];
    render(
      <UploadReviewDialog
        open
        files={files}
        uploading={false}
        optimizing={false}
        error={null}
        onAddFiles={vi.fn()}
        onRemoveFile={onRemoveFile}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Remove b.jpg" }));
    expect(onRemoveFile).toHaveBeenCalledWith(1);
  });

  it("disables the upload button when there are no staged files", () => {
    render(
      <UploadReviewDialog
        open
        files={[]}
        uploading={false}
        optimizing={false}
        error={null}
        onAddFiles={vi.fn()}
        onRemoveFile={vi.fn()}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: /Upload \d+ photos?/ })).toBeDisabled();
  });

  it("shows the error banner and keeps the dialog usable", () => {
    render(
      <UploadReviewDialog
        open
        files={[makeFile("a.jpg")]}
        uploading={false}
        optimizing={false}
        error="Network error."
        onAddFiles={vi.fn()}
        onRemoveFile={vi.fn()}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(screen.getByText("Network error.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Upload 1 photo" })).toBeEnabled();
  });

  it("invokes onConfirm and onCancel when their buttons are clicked", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <UploadReviewDialog
        open
        files={[makeFile("a.jpg")]}
        uploading={false}
        optimizing={false}
        error={null}
        onAddFiles={vi.fn()}
        onRemoveFile={vi.fn()}
        onCancel={onCancel}
        onConfirm={onConfirm}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Upload 1 photo" }));
    expect(onConfirm).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalled();
  });

  it("forwards raw files for duplicate checks after preparation", () => {
    const onAddFiles = vi.fn();
    const existing = makeFile("a.jpg", 1024);
    render(
      <UploadReviewDialog
        open
        files={[existing]}
        uploading={false}
        optimizing={false}
        error={null}
        onAddFiles={onAddFiles}
        onRemoveFile={vi.fn()}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    const addMoreButton = screen.getByRole("button", { name: "Add more" });
    const addMoreInput = addMoreButton.parentElement?.querySelector(
      'input[type="file"]',
    );
    if (!(addMoreInput instanceof HTMLInputElement)) {
      throw new Error("Add-more input not rendered next to the button.");
    }
    fireEvent.change(addMoreInput, {
      target: {
        files: [
          makeFile("a.jpg", 1024),
          makeFile("c.jpg", 4096),
        ],
      },
    });

    expect(onAddFiles).toHaveBeenCalledTimes(1);
    expect(onAddFiles.mock.calls[0][0]).toHaveLength(2);
    expect(onAddFiles.mock.calls[0][0][1].name).toBe("c.jpg");
  });

  it("shows the optimizing status and disables actions while preprocessing", () => {
    render(
      <UploadReviewDialog
        open
        files={[makeFile("a.jpg")]}
        uploading={false}
        optimizing
        error={null}
        onAddFiles={vi.fn()}
        onRemoveFile={vi.fn()}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent("Optimizing photos…");
    expect(screen.getByRole("button", { name: "Upload 1 photo" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add more" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Remove a.jpg" })).toBeDisabled();
  });

  it("keeps matching camera filenames distinct and uses the shifted indexes for retake and remove", () => {
    const camera = (bytes: string) => new File([bytes], "camera.jpg", {
      type: "image/jpeg", lastModified: 1700000000000,
    });
    const first = camera("a");
    const second = camera("b");
    const third = camera("c");
    const props = {
      open: true, uploading: false, optimizing: false, error: null,
      onAddFiles: vi.fn(), onRemoveFile: vi.fn(), onCancel: vi.fn(), onConfirm: vi.fn(),
    };
    const view = render(<UploadReviewDialog {...props} files={[first, second, third]} />);
    const images = () => screen.getAllByAltText("camera.jpg");
    const [, secondImage, thirdImage] = images();
    view.rerender(<UploadReviewDialog {...props} files={[second, third]} />);
    expect(images()[0]).toBe(secondImage);
    expect(images()[1]).toBe(thirdImage);
    expect(URL.createObjectURL).toHaveBeenCalledTimes(3);
    expect(vi.mocked(URL.revokeObjectURL).mock.calls).toEqual([["blob:staged-1"]]);

    const replacement = camera("d");
    const input = screen.getByRole("dialog").querySelector('input[capture="environment"]');
    if (!input) throw new Error("Missing retake input");
    fireEvent.change(input, { target: { files: [replacement] } });
    expect(props.onAddFiles).toHaveBeenCalledWith([replacement], 0);
    view.rerender(<UploadReviewDialog {...props} files={[replacement, third]} />);
    expect(images()[0]).toHaveAttribute("src", "blob:staged-4");
    expect(images()[1]).toBe(thirdImage);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:staged-2");
    fireEvent.click(screen.getAllByRole("button", { name: "Remove camera.jpg" })[1]);
    expect(props.onRemoveFile).toHaveBeenCalledWith(1);
    view.unmount();
    expect(vi.mocked(URL.revokeObjectURL).mock.calls.flat().sort()).toEqual([
      "blob:staged-1", "blob:staged-2", "blob:staged-3", "blob:staged-4",
    ]);
  });

  it("moves focus to the next remove button, falling back to the previous one at the end", () => {
    const files = [makeFile("a.jpg"), makeFile("b.jpg"), makeFile("c.jpg")];
    const props = {
      open: true, uploading: false, optimizing: false, error: null,
      onAddFiles: vi.fn(), onRemoveFile: vi.fn(), onCancel: vi.fn(), onConfirm: vi.fn(),
    };
    const view = render(<UploadReviewDialog {...props} files={files} />);
    const remove = (name: string) => screen.getByRole("button", { name: `Remove ${name}` });
    remove("b.jpg").focus();
    fireEvent.click(remove("b.jpg"));
    view.rerender(<UploadReviewDialog {...props} files={[files[0], files[2]]} />);
    expect(remove("c.jpg")).toHaveFocus();
    fireEvent.click(remove("c.jpg"));
    view.rerender(<UploadReviewDialog {...props} files={[files[0]]} />);
    expect(remove("a.jpg")).toHaveFocus();
  });

  it("replaces only the retaken preview and releases every URL under Strict Mode", () => {
    const first = makeFile("camera.jpg");
    const other = makeFile("other.jpg");
    const props = {
      open: true, uploading: false, optimizing: false, error: null,
      onAddFiles: vi.fn(), onRemoveFile: vi.fn(), onCancel: vi.fn(), onConfirm: vi.fn(),
    };
    const view = render(<UploadReviewDialog {...props} files={[first, other]} />, { reactStrictMode: true });
    const firstUrl = screen.getByAltText(first.name).getAttribute("src");
    const otherUrl = screen.getByAltText(other.name).getAttribute("src");
    view.rerender(<UploadReviewDialog {...props} files={[makeFile(first.name), other]} />);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(firstUrl);
    expect(screen.getByAltText(other.name)).toHaveAttribute("src", otherUrl);
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith(otherUrl);
    view.unmount();
    expect(vi.mocked(URL.revokeObjectURL).mock.calls).toHaveLength(vi.mocked(URL.createObjectURL).mock.calls.length);
  });

  it("revokes object URLs for staged files when the file list changes or the dialog closes", () => {
    const file = makeFile("a.jpg");
    const { rerender } = render(
      <UploadReviewDialog
        open
        files={[file]}
        uploading={false}
        optimizing={false}
        error={null}
        onAddFiles={vi.fn()}
        onRemoveFile={vi.fn()}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);

    rerender(
      <UploadReviewDialog
        open={false}
        files={[file]}
        uploading={false}
        optimizing={false}
        error={null}
        onAddFiles={vi.fn()}
        onRemoveFile={vi.fn()}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:staged-1");
  });
});
