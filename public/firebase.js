const firebaseConfig = {
  apiKey: "AIzaSyCDLCNXbKG9OyVYaHp7LmeNg9GuYGiAka4",
  authDomain: "tarvis-d3194.firebaseapp.com",
  projectId: "tarvis-d3194",
  storageBucket: "tarvis-d3194.firebasestorage.app",
  messagingSenderId: "924840739966",
  appId: "1:924840739966:web:aaf41a00910ee2e14d442f"
};

firebase.initializeApp(firebaseConfig);

const auth = firebase.auth();
const db = firebase.firestore();