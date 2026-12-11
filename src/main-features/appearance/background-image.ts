import { browser, getExtensionImage } from "../../common/utils.js";
import { isValidImage } from "../../fixes-utils/utils.js";
import { getImageURL, type SMPPImage } from "../modules/images.js";

export async function setBackground(themeName: string) {
  function displayBackgroundImage(
    imageSrc: string | null,
    backgroundColor?: string
  ) {
    document.documentElement.style.setProperty(
      "--background-color",
      `transparent`
    );
    let imgContainer =
      (document.getElementById(
        "smpp-background-image-container"
      ) as HTMLDivElement) || document.createElement("div");
    imgContainer.id = "smpp-background-image-container";
    imgContainer.classList.add("smpp-background-image-container");

    const transparentTopbar = document.body.classList.contains(
      "smpp-topbar-transparent"
    );

    imgContainer.style.top = transparentTopbar ? "0px" : "41px";
    imgContainer.style.height = transparentTopbar ? "100vh" : "";

    if (backgroundColor) {
      imgContainer.style.setProperty("background", backgroundColor, "important");
    } else {
      imgContainer.style.removeProperty("background");
    }

    let img =
      (document.getElementById("smpp-background-image") as HTMLImageElement) ||
      document.createElement("img");
    img.id = "smpp-background-image";
    img.classList.add("smpp-background-image");

    if (imageSrc && !backgroundColor) {
      img.classList.remove("image-not-available");
      img.src = imageSrc;
    } else {
      img.classList.add("image-not-available");
      img.src = "";
    }

    if (
      !document.getElementById("smpp-background-image") &&
      !document.getElementById("tinymce")
    ) {
      document.body.appendChild(imgContainer);
      imgContainer.appendChild(img);
    }
  }

  const theme = (await browser.runtime.sendMessage({
    action: "getTheme",
    name: themeName,
  })) as { cssProperties?: { [key: string]: string } } | undefined;
  const backgroundColor = theme?.cssProperties?.["--color-background"];
  if (backgroundColor) {
    displayBackgroundImage(null, backgroundColor);
    return;
  }

  let imageURL = await getImageURL(
    themeName,
    async () => {
      return await getExtensionImage("theme-backgrounds/" + themeName + ".jpg");
    },
    false
  );
  if (await isValidImage(imageURL.url)) {
    displayBackgroundImage(imageURL.url);
  } else {
    displayBackgroundImage(null);
  }
}
