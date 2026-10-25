import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, GoogleAuthProvider } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// Lisää tähän omat toimivat Firebase-arvosi.
const firebaseConfig = {
  apiKey: "AIzaSyCoUM3sGrK5baXDOmjgg7NaAJUL426Jslo",
  authDomain: "mita-tanaan-syotaisiin.web.app",
  projectId: "mita-tanaan-syotaisiin",
  storageBucket: "mita-tanaan-syotaisiin.firebasestorage.app",
  messagingSenderId: "202424675568",
  appId: "1:202424675568:web:06aa412ebc9b26ae206635"
};

const app = initializeApp(firebaseConfig);

export const auth = getAuth(app);
export const GoogleProvider = new GoogleAuthProvider();
export const db = getFirestore(app);
